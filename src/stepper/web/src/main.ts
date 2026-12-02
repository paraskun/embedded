import { basicSetup } from "codemirror";
import { Compartment, EditorState } from "@codemirror/state";
import { indentWithTab } from "@codemirror/commands";
import { EditorView, keymap, placeholder } from "@codemirror/view";
import { connectProgramDevice, readProgramSource, sendProgramSource, readProgramEnabled, setProgramEnabled, MAX_SOURCE_BYTES, type ProgramConnection } from "./ble";
import "./style.css";

const encoder = new TextEncoder();
const editorElement = document.querySelector<HTMLDivElement>("#editor")!;
const byteCount = document.querySelector<HTMLSpanElement>("#byte-count")!;
const connectButton = document.querySelector<HTMLButtonElement>("#connect")!;
const sendButton = document.querySelector<HTMLButtonElement>("#send")!;
const runButton = document.querySelector<HTMLButtonElement>("#run")!;
const stopButton = document.querySelector<HTMLButtonElement>("#stop")!;
const checkButton = document.querySelector<HTMLButtonElement>("#check-status")!;
const programStatus = document.querySelector<HTMLElement>("#program-status")!;
const deviceName = document.querySelector<HTMLElement>("#device-name")!;
const connectionDetail = document.querySelector<HTMLParagraphElement>("#connection-detail")!;
const status = document.querySelector<HTMLParagraphElement>("#status")!;
const editorAccess = new Compartment();

let connection: ProgramConnection | undefined;
let connecting = false;
let sending = false;
let controlling = false;
let enabled: boolean | undefined;
let sourceBytes = 0;
let sourceLoaded = false;

function showStatus(message: string, isError = false): void {
  status.textContent = message;
  status.classList.toggle("over-limit", isError);
}

function updateConnection(): void {
  const busy = connecting || sending || controlling;
  const editable = !!connection && sourceLoaded && !connecting;
  if (editor.state.readOnly === editable) {
    editor.dispatch({ effects: editorAccess.reconfigure([
      EditorState.readOnly.of(!editable),
      EditorView.editable.of(editable),
    ]) });
  }
  sendButton.disabled = !editable || busy || sourceBytes > MAX_SOURCE_BYTES;
  sendButton.textContent = sending ? "Sending…" : "Send to device";
  runButton.disabled = !connection || busy;
  stopButton.disabled = !connection || busy;
  checkButton.disabled = !connection || busy;
  programStatus.textContent = !connection || enabled === undefined
    ? "Script enable: Unknown"
    : `Script enable: ${enabled ? "Enabled" : "Disabled"} (last checked)`;
  connectButton.disabled = connecting || !window.isSecureContext || !navigator.bluetooth;
  connectButton.textContent = connecting
    ? "Connecting…"
    : connection ? "Disconnect" : "Connect device";
  deviceName.textContent = connection?.device.name || (connection ? "Connected device" : "No device connected");
  connectionDetail.textContent = connection
    ? "Connected · Program source and enable controls discovered"
    : "ESP32-C3 · Bluetooth LE";
}

connectButton.addEventListener("click", async () => {
  if (connecting) {
    return;
  }
  if (connection) {
    connection.disconnect();
    connection = undefined;
    enabled = undefined;
    sourceLoaded = false;
    updateConnection();
    showStatus("Disconnected. The editor is read-only. Reconnecting will load the device script.");
    return;
  }

  connecting = true;
  sourceLoaded = false;
  updateConnection();
  showStatus("Choose your device. Connecting and discovering the program source…");

  try {
    connection = await connectProgramDevice(navigator.bluetooth, () => {
      connection = undefined;
      enabled = undefined;
      sourceLoaded = false;
      updateConnection();
      showStatus("Device disconnected. The editor is read-only. Reconnecting will load the device script.");
    });
    const activeConnection = connection;
    showStatus("Connected. Loading program source from device…");
    const source = await readProgramSource(activeConnection);
    if (connection !== activeConnection) {
      return;
    }
    // A new device session must not inherit edits or undo history from the previous one.
    editor.setState(EditorState.create({ doc: source, extensions: editorExtensions }));
    sourceLoaded = true;
    updateByteCount(source);
    const deviceEnabled = await readProgramEnabled(activeConnection);
    if (connection === activeConnection) {
      enabled = deviceEnabled;
      showStatus("Device script loaded. Ready to edit. Run uses the source already stored on the device.");
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : "Bluetooth connection failed.";
    showStatus(`${reason} ${connection && !sourceLoaded ? "The editor is locked. Disconnect and reconnect to retry loading the script." : ""}`.trim(), true);
  } finally {
    connecting = false;
    updateConnection();
  }
});

function updateByteCount(source: string): void {
  const size = encoder.encode(source).byteLength;
  sourceBytes = size;

  byteCount.textContent = `${size} / ${MAX_SOURCE_BYTES} bytes`;
  byteCount.classList.toggle("over-limit", size > MAX_SOURCE_BYTES);
  updateConnection();
}

const editorExtensions = [
  basicSetup,
  editorAccess.of([EditorState.readOnly.of(true), EditorView.editable.of(false)]),
  keymap.of([indentWithTab]),
  placeholder("Connect a device to load and edit its Rhai script…"),
  EditorView.contentAttributes.of({ "aria-label": "Rhai program source" }),
  EditorView.lineWrapping,
  EditorView.updateListener.of((update) => {
    if (update.docChanged) {
      updateByteCount(update.state.doc.toString());
    }
  }),
];

const editor = new EditorView({
  parent: editorElement,
  extensions: editorExtensions,
});

updateByteCount(editor.state.doc.toString());

sendButton.addEventListener("click", async () => {
  const activeConnection = connection;
  if (!activeConnection || !sourceLoaded || connecting || sending || controlling) {
    return;
  }

  const originalDocument = editor.state.doc;
  sending = true;
  updateConnection();
  showStatus("Sending program source to device…");

  try {
    const size = await sendProgramSource(activeConnection, originalDocument.toString());
    if (connection !== activeConnection) {
      return;
    }

    const edited = editor.state.doc !== originalDocument;
    showStatus(`Sent ${size} bytes to device. ${edited ? "Newer editor changes have not been sent." : "Source stored; the script was not run."}`);
  } catch (error) {
    if (connection === activeConnection) {
      const reason = error instanceof Error ? error.message : "Bluetooth write failed.";
      showStatus(`${reason} Your editor is unchanged. Reconnecting will reload the stored source and replace unsent edits.`, true);
    }
  } finally {
    sending = false;
    updateConnection();
  }
});

async function controlProgram(requested?: boolean): Promise<void> {
  const activeConnection = connection;
  if (!activeConnection || connecting || sending || controlling) {
    return;
  }

  controlling = true;
  enabled = undefined;
  updateConnection();
  showStatus(requested === undefined ? "Checking script enable status…" : requested ? "Enabling the stored script…" : "Disabling the stored script…");

  try {
    const deviceEnabled = requested === undefined
      ? await readProgramEnabled(activeConnection)
      : await setProgramEnabled(activeConnection, requested);
    if (connection !== activeConnection) {
      return;
    }

    enabled = deviceEnabled;
    showStatus(`Device enable flag is ${deviceEnabled ? "enabled" : "disabled"}. ${requested === true ? "Run uses the stored source, not unsent editor changes." : "This flag does not confirm actual script execution."}`);
  } catch (error) {
    if (connection === activeConnection) {
      showStatus(`${error instanceof Error ? error.message : "Script control failed."} Enable status is unknown; check status before retrying.`, true);
    }
  } finally {
    controlling = false;
    updateConnection();
  }
}

runButton.addEventListener("click", () => { void controlProgram(true); });
stopButton.addEventListener("click", () => { void controlProgram(false); });
checkButton.addEventListener("click", () => { void controlProgram(); });

if (!window.isSecureContext) {
  showStatus("Bluetooth requires a secure context. Open this panel on localhost or HTTPS.", true);
} else if (!navigator.bluetooth) {
  showStatus("Web Bluetooth is unavailable. Use a supported Chrome or Edge browser on desktop or Android.", true);
} else {
  connectButton.disabled = false;
  showStatus("Connect your device to load its script automatically and enable editing.");
}
