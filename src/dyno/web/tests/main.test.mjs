import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import test from "node:test";
import { JSDOM } from "jsdom";
import { EditorView } from "@codemirror/view";
import { undo } from "@codemirror/commands";
import { PROGRAM_ENABLE_UUID } from "../src/ble.ts";

// Match Vite's CSS handling and extensionless TypeScript imports in Node.
registerHooks({
  resolve(specifier, context, nextResolve) {
    return nextResolve(specifier === "./ble" ? "./ble.ts" : specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true };
    return nextLoad(url, context);
  },
});

const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
let session = 0;

async function setup(t, readSource) {
  const dom = new JSDOM(html, { url: "http://localhost", pretendToBeVisual: true });
  // jsdom has no layout engine; CodeMirror still measures text during animation frames.
  dom.window.Range.prototype.getClientRects = () => [];
  dom.window.Range.prototype.getBoundingClientRect = () => new dom.window.DOMRect();
  for (const name of ["window", "Window", "document", "navigator", "MutationObserver", "HTMLElement", "Node", "getComputedStyle"]) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value: dom.window[name] });
    t.after(() => previous ? Object.defineProperty(globalThis, name, previous) : delete globalThis[name]);
  }
  Object.defineProperty(dom.window, "isSecureContext", { value: true });
  const device = new dom.window.EventTarget();
  const calls = [];
  const source = {
    properties: { read: true, write: true },
    async readValue() {
      calls.push("source");
      const text = await readSource();
      return new DataView(new TextEncoder().encode(text).buffer);
    },
  };
  const enable = {
    properties: { read: true, write: true },
    async readValue() {
      calls.push("enable");
      return new DataView(new Uint8Array([0]).buffer);
    },
  };
  device.gatt = {
    connected: false,
    async connect() { this.connected = true; return this; },
    async getPrimaryService() {
      return { async getCharacteristic(uuid) { return uuid === PROGRAM_ENABLE_UUID ? enable : source; } };
    },
    disconnect() {
      this.connected = false;
      device.dispatchEvent(new dom.window.Event("gattserverdisconnected"));
    },
  };
  Object.defineProperty(dom.window.navigator, "bluetooth", {
    value: { async requestDevice() { return device; } },
  });
  await import(`../src/main.ts?session=${session++}`);
  const editor = EditorView.findFromDOM(dom.window.document.querySelector(".cm-editor"));
  t.after(() => { editor.destroy(); dom.window.close(); });
  const button = (id) => dom.window.document.getElementById(id);
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  return { editor, button, device, calls, settle };
}

test("loads the device script automatically and locks editing before connection and after disconnect", async (t) => {
  let source = "let speed = 100;";
  const ui = await setup(t, () => source);
  assert.equal(ui.editor.state.readOnly, true);
  assert.equal(ui.button("read"), null);
  assert.equal(ui.editor.contentDOM.getAttribute("contenteditable"), "false");
  ui.button("connect").click();
  await ui.settle();
  assert.deepEqual(ui.calls, ["source", "enable"]);
  assert.equal(ui.editor.state.doc.toString(), source);
  assert.equal(ui.editor.state.readOnly, false);
  assert.equal(ui.button("send").disabled, false);

  ui.editor.dispatch({ changes: { from: 0, insert: "// local edit\n" } });
  ui.button("connect").click();
  assert.equal(ui.editor.state.readOnly, true);
  assert.equal(ui.button("send").disabled, true);
  source = "// another device script";
  ui.button("connect").click();
  await ui.settle();
  assert.equal(ui.editor.state.doc.toString(), source);
  assert.equal(undo(ui.editor), false, "old device edits must not be recoverable in the new session");

  ui.device.gatt.disconnect();
  assert.equal(ui.editor.state.readOnly, true);
  assert.equal(ui.editor.contentDOM.getAttribute("contenteditable"), "false");
});

test("keeps the editor locked while loading and allows an empty device script", async (t) => {
  let finish;
  const ui = await setup(t, () => new Promise((resolve) => { finish = resolve; }));
  ui.button("connect").click();
  await ui.settle();
  assert.equal(ui.editor.state.readOnly, true);
  assert.equal(ui.button("send").disabled, true);
  finish("");
  await ui.settle();
  assert.equal(ui.editor.state.doc.toString(), "");
  assert.equal(ui.editor.state.readOnly, false);
});

test("failed initial reads keep editing and sending locked until a successful reconnect", async (t) => {
  let fail = true;
  const ui = await setup(t, () => {
    if (fail) throw new Error("Read failed");
    return "// recovered";
  });
  ui.button("connect").click();
  await ui.settle();
  assert.equal(ui.editor.state.readOnly, true);
  assert.equal(ui.button("send").disabled, true);
  assert.match(ui.button("status").textContent, /editor is locked/);
  assert.match(ui.button("status").textContent, /reconnect to retry/);
  ui.button("connect").click();
  fail = false;
  ui.button("connect").click();
  await ui.settle();
  assert.equal(ui.editor.state.doc.toString(), "// recovered");
  assert.equal(ui.editor.state.readOnly, false);
});

test("disconnecting during the initial read does not unlock or replace the editor", async (t) => {
  let finish;
  const ui = await setup(t, () => new Promise((resolve) => { finish = resolve; }));
  ui.button("connect").click();
  await ui.settle();
  ui.device.gatt.disconnect();
  finish("// stale source");
  await ui.settle();
  assert.equal(ui.editor.state.readOnly, true);
  assert.equal(ui.editor.state.doc.toString(), "");
  assert.equal(ui.button("send").disabled, true);
});
