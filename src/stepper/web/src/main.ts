import { basicSetup } from "codemirror";
import { indentWithTab, isolateHistory } from "@codemirror/commands";
import { EditorView, keymap, placeholder } from "@codemirror/view";
import { connectProgramDevice, readProgramSource, sendProgramSource, readProgramEnabled, setProgramEnabled, MAX_SOURCE_BYTES, type ProgramConnection } from "./ble";
import "./style.css";

const encoder = new TextEncoder();
const editorElement = document.querySelector<HTMLDivElement>("#editor")!;
const byteCount = document.querySelector<HTMLSpanElement>("#byte-count")!;
const connectButton = document.querySelector<HTMLButtonElement>("#connect")!;
const readButton = document.querySelector<HTMLButtonElement>("#read")!;
const sendButton = document.querySelector<HTMLButtonElement>("#send")!;
const runButton = document.querySelector<HTMLButtonElement>("#run")!;
const stopButton = document.querySelector<HTMLButtonElement>("#stop")!;
const checkButton = document.querySelector<HTMLButtonElement>("#check-status")!;
const programStatus = document.querySelector<HTMLElement>("#program-status")!;
const deviceName = document.querySelector<HTMLElement>("#device-name")!;
const connectionDetail = document.querySelector<HTMLParagraphElement>("#connection-detail")!;
const status = document.querySelector<HTMLParagraphElement>("#status")!;

let connection: ProgramConnection | undefined;
let connecting = false;
let reading = false;
let sending = false;
let controlling = false;
let enabled: boolean | undefined;
let sourceBytes = 0;

function showStatus(message: string, isError = false): void {
  status.textContent = message;
  status.classList.toggle("over-limit", isError);
}

function updateConnection(): void {
  const busy = connecting || reading || sending || controlling;
  readButton.disabled = !connection || busy;
  readButton.textContent = reading ? "Reading…" : "Read from device";
  sendButton.disabled = !connection || busy || sourceBytes > MAX_SOURCE_BYTES;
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
    updateConnection();
    showStatus("Disconnected. Your script remains in the editor.");
    return;
  }

  connecting = true;
  updateConnection();
  showStatus("Choose your device. Connecting and discovering the program source…");

  try {
    connection = await connectProgramDevice(navigator.bluetooth, () => {
      connection = undefined;
      enabled = undefined;
      updateConnection();
      showStatus("Device disconnected. Your script remains in the editor. Connect again to retry.");
    });
    const activeConnection = connection;
    const deviceEnabled = await readProgramEnabled(activeConnection);
    if (connection === activeConnection) {
      enabled = deviceEnabled;
      showStatus("Connection ready. Status checked. Run uses the source already stored on the device.");
    }
  } catch (error) {
    showStatus(error instanceof Error ? error.message : "Bluetooth connection failed. Please try again.", true);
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

const editor = new EditorView({
  parent: editorElement,
  extensions: [
    basicSetup,
    keymap.of([indentWithTab]),
    placeholder("Write your Rhai script here…"),
    EditorView.contentAttributes.of({ "aria-label": "Rhai program source" }),
    EditorView.lineWrapping,
    EditorView.updateListener.of((update) => {
      if (update.docChanged) {
        updateByteCount(update.state.doc.toString());
      }
    }),
  ],
});

updateByteCount(editor.state.doc.toString());

readButton.addEventListener("click", async () => {
  const activeConnection = connection;
  if (!activeConnection || connecting || reading || sending || controlling) {
    return;
  }

  const originalDocument = editor.state.doc;
  reading = true;
  updateConnection();
  showStatus("Reading program source from device…");

  try {
    const source = await readProgramSource(activeConnection);
    if (connection !== activeConnection) {
      return;
    }
    if (editor.state.doc !== originalDocument) {
      showStatus("The editor changed during the read. Your edits were kept; read again to replace them.");
      return;
    }

    editor.dispatch({
      changes: { from: 0, to: editor.state.doc.length, insert: source },
      selection: { anchor: 0 },
      annotations: isolateHistory.of("full"),
      userEvent: "input",
    });
    showStatus(`Read ${encoder.encode(source).byteLength} bytes from device. Previous editor contents can be restored with Undo.`);
  } catch (error) {
    if (connection === activeConnection) {
      showStatus(error instanceof Error ? error.message : "Could not read program source. The editor was not changed.", true);
    }
  } finally {
    reading = false;
    updateConnection();
  }
});

sendButton.addEventListener("click", async () => {
  const activeConnection = connection;
  if (!activeConnection || connecting || reading || sending || controlling) {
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
      showStatus(`${reason} Your editor is unchanged. Read back to check the stored source before retrying.`, true);
    }
  } finally {
    sending = false;
    updateConnection();
  }
});

async function controlProgram(requested?: boolean): Promise<void> {
  const activeConnection = connection;
  if (!activeConnection || connecting || reading || sending || controlling) {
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
  showStatus("Connect your device to discover its program source. Your script will not be changed.");
}
