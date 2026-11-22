import assert from "node:assert/strict";
import test from "node:test";
import {
  connectProgramDevice,
  readProgramSource,
  sendProgramSource,
  readProgramEnabled,
  setProgramEnabled,
  PROGRAM_SERVICE_UUID,
  PROGRAM_SOURCE_UUID,
  PROGRAM_ENABLE_UUID,
} from "../src/ble.ts";

function mockBluetooth(options = {}) {
  const device = new EventTarget();
  const source = { properties: { read: true, write: true, ...options.properties } };
  const enable = { properties: { read: true, write: true, ...options.enableProperties } };
  const calls = [];
  const service = {
    async getCharacteristic(uuid) {
      calls.push(["characteristic", uuid]);
      if (options.discoveryError) throw options.discoveryError;
      if (options.disconnectDuringDiscovery) device.gatt.disconnect();
      if (uuid === PROGRAM_ENABLE_UUID) {
        if (options.enableDiscoveryError) throw options.enableDiscoveryError;
        return enable;
      }
      return source;
    },
  };
  device.name = "ESP32-C3";
  device.gatt = {
    connected: false,
    async connect() {
      calls.push(["connect"]);
      this.connected = true;
      return this;
    },
    async getPrimaryService(uuid) {
      calls.push(["service", uuid]);
      return service;
    },
    disconnect() {
      calls.push(["disconnect"]);
      this.connected = false;
      device.dispatchEvent(new Event("gattserverdisconnected"));
    },
  };
  const bluetooth = {
    async requestDevice(request) {
      calls.push(["request", request]);
      return device;
    },
  };
  return { bluetooth, device, source, enable, calls };
}

test("filters by program service and discovers the source without transferring data", async () => {
  const mock = mockBluetooth();
  const connection = await connectProgramDevice(mock.bluetooth, () => {});

  assert.equal(connection.device, mock.device);
  assert.equal(connection.source, mock.source);
  assert.equal(connection.enable, mock.enable);
  assert.deepEqual(mock.calls, [
    ["request", { filters: [{ services: [PROGRAM_SERVICE_UUID] }] }],
    ["connect"],
    ["service", PROGRAM_SERVICE_UUID],
    ["characteristic", PROGRAM_SOURCE_UUID],
    ["characteristic", PROGRAM_ENABLE_UUID],
  ]);
});

test("unexpected disconnect notifies once and removes the event listener", async () => {
  const mock = mockBluetooth();
  let notifications = 0;
  await connectProgramDevice(mock.bluetooth, () => notifications++);

  mock.device.gatt.disconnect();
  mock.device.dispatchEvent(new Event("gattserverdisconnected"));
  assert.equal(notifications, 1);
});

test("manual disconnect does not call the unexpected-disconnect callback", async () => {
  const mock = mockBluetooth();
  let notifications = 0;
  const connection = await connectProgramDevice(mock.bluetooth, () => notifications++);

  connection.disconnect();
  assert.equal(mock.device.gatt.connected, false);
  assert.equal(notifications, 0);
});

test("discovery failure disconnects and releases the event listener", async () => {
  const error = new Error("Source characteristic not found");
  const mock = mockBluetooth({ discoveryError: error });
  let notifications = 0;

  await assert.rejects(connectProgramDevice(mock.bluetooth, () => notifications++), error);
  assert.equal(mock.device.gatt.connected, false);
  mock.device.dispatchEvent(new Event("gattserverdisconnected"));
  assert.equal(notifications, 0);
});

test("rejects a characteristic without write-with-response support", async () => {
  const mock = mockBluetooth({ properties: { write: false } });

  await assert.rejects(connectProgramDevice(mock.bluetooth, () => {}), /reading and writing/);
  assert.equal(mock.device.gatt.connected, false);
});

test("disconnect during discovery does not report a ready connection", async () => {
  const mock = mockBluetooth({ disconnectDuringDiscovery: true });

  await assert.rejects(connectProgramDevice(mock.bluetooth, () => {}), /disconnected during discovery/);
});

test("chooser cancellation gives a retryable message", async () => {
  const bluetooth = {
    async requestDevice() {
      throw new DOMException("Cancelled", "NotFoundError");
    },
  };

  await assert.rejects(connectProgramDevice(bluetooth, () => {}), /No device selected/);
});

async function readableConnection(readValue) {
  const mock = mockBluetooth();
  mock.source.readValue = readValue;
  const connection = await connectProgramDevice(mock.bluetooth, () => {});
  return connection;
}

test("reads UTF-8 source from the DataView's byte range", async () => {
  const bytes = new TextEncoder().encode("!// café\n!");
  const connection = await readableConnection(async () => new DataView(bytes.buffer, 1, bytes.length - 2));

  assert.equal(await readProgramSource(connection), "// café\n");
});

test("reads an empty program", async () => {
  const connection = await readableConnection(async () => new DataView(new ArrayBuffer(0)));

  assert.equal(await readProgramSource(connection), "");
});

test("reads a full 512-byte program", async () => {
  const bytes = new TextEncoder().encode("x".repeat(512));
  const connection = await readableConnection(async () => new DataView(bytes.buffer));

  assert.equal(await readProgramSource(connection), "x".repeat(512));
});

test("rejects oversized or invalid UTF-8 source", async () => {
  const oversized = await readableConnection(async () => new DataView(new ArrayBuffer(513)));
  await assert.rejects(readProgramSource(oversized), /512-byte limit/);

  const invalid = await readableConnection(async () => new DataView(new Uint8Array([0xff]).buffer));
  await assert.rejects(readProgramSource(invalid), /not valid UTF-8/);
});

test("does not read from a disconnected device", async () => {
  const connection = await readableConnection(() => assert.fail("must not read"));
  connection.disconnect();

  await assert.rejects(readProgramSource(connection), /Reconnect before reading/);
});

test("propagates read failures", async () => {
  const error = new Error("GATT read failed");
  const connection = await readableConnection(async () => { throw error; });

  await assert.rejects(readProgramSource(connection), error);
});

test("rejects a result if the device disconnects during the read", async () => {
  const connection = await readableConnection(async () => {
    connection.device.gatt.disconnect();
    return new DataView(new ArrayBuffer(0));
  });

  await assert.rejects(readProgramSource(connection), /disconnected while reading/);
});

async function writableConnection(writeValueWithResponse) {
  const mock = mockBluetooth();
  mock.source.writeValueWithResponse = writeValueWithResponse;
  return connectProgramDevice(mock.bluetooth, () => {});
}

test("sends the full source as one UTF-8 write with response", async () => {
  const writes = [];
  const connection = await writableConnection(async (bytes) => writes.push(bytes));
  const source = "// café\nlet speed = 100;";

  assert.equal(await sendProgramSource(connection, source), new TextEncoder().encode(source).length);
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0], new TextEncoder().encode(source));
});

test("sends an empty value to clear the program", async () => {
  const writes = [];
  const connection = await writableConnection(async (bytes) => writes.push(bytes));

  assert.equal(await sendProgramSource(connection, ""), 0);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].byteLength, 0);
});

test("sends exactly 512 UTF-8 bytes without splitting", async () => {
  const writes = [];
  const connection = await writableConnection(async (bytes) => writes.push(bytes));

  assert.equal(await sendProgramSource(connection, "é".repeat(256)), 512);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].byteLength, 512);
});

test("rejects oversized UTF-8 source without writing", async () => {
  const connection = await writableConnection(() => assert.fail("must not write"));

  await assert.rejects(sendProgramSource(connection, "é".repeat(257)), /512-byte UTF-8 limit/);
});

test("does not write to a disconnected device", async () => {
  const connection = await writableConnection(() => assert.fail("must not write"));
  connection.disconnect();

  await assert.rejects(sendProgramSource(connection, "let x = 1;"), /Reconnect before sending/);
});

test("propagates write failures", async () => {
  const error = new Error("GATT write failed");
  const connection = await writableConnection(async () => { throw error; });

  await assert.rejects(sendProgramSource(connection, "let x = 1;"), error);
});

test("does not report success after a disconnect during sending", async () => {
  const connection = await writableConnection(async () => connection.device.gatt.disconnect());

  await assert.rejects(sendProgramSource(connection, "let x = 1;"), /disconnected while sending/);
});

async function controllableConnection(value = 0) {
  const mock = mockBluetooth();
  const writes = [];
  mock.enable.readValue = async () => new DataView(new Uint8Array([value]).buffer);
  mock.enable.writeValueWithResponse = async (bytes) => {
    writes.push([...bytes]);
    value = bytes[0];
  };
  const connection = await connectProgramDevice(mock.bluetooth, () => {});
  return { connection, writes };
}

test("reads disabled and enabled states without writing", async () => {
  for (const state of [0, 1]) {
    const { connection, writes } = await controllableConnection(state);
    assert.equal(await readProgramEnabled(connection), state === 1);
    assert.deepEqual(writes, []);
  }
});

test("Run and Stop write single-byte booleans and read back the stored state", async () => {
  const { connection, writes } = await controllableConnection();

  assert.equal(await setProgramEnabled(connection, true), true);
  assert.equal(await setProgramEnabled(connection, false), false);
  assert.deepEqual(writes, [[1], [0]]);
});

test("reports the read-back flag rather than assuming the requested state", async () => {
  const { connection } = await controllableConnection();
  connection.enable.writeValueWithResponse = async () => {};

  assert.equal(await setProgramEnabled(connection, true), false);
});

test("status decoding respects the DataView byte offset", async () => {
  const { connection } = await controllableConnection();
  connection.enable.readValue = async () => new DataView(new Uint8Array([9, 1, 9]).buffer, 1, 1);

  assert.equal(await readProgramEnabled(connection), true);
});

test("rejects malformed enable status", async () => {
  const { connection } = await controllableConnection();
  for (const bytes of [[], [2], [0, 1]]) {
    connection.enable.readValue = async () => new DataView(new Uint8Array(bytes).buffer);
    await assert.rejects(readProgramEnabled(connection), /invalid enable value/);
  }
});

test("rejects status checks and controls when disconnected", async () => {
  const { connection, writes } = await controllableConnection();
  connection.disconnect();

  await assert.rejects(readProgramEnabled(connection), /Reconnect before checking/);
  await assert.rejects(setProgramEnabled(connection, true), /Reconnect before running/);
  assert.deepEqual(writes, []);
});

test("does not report a state after disconnecting during a status check", async () => {
  const { connection } = await controllableConnection();
  connection.enable.readValue = async () => {
    connection.device.gatt.disconnect();
    return new DataView(new Uint8Array([1]).buffer);
  };

  await assert.rejects(readProgramEnabled(connection), /disconnected while checking/);
});

test("propagates enable write failures and read-back failures", async () => {
  const { connection } = await controllableConnection();
  const writeError = new Error("Enable write failed");
  connection.enable.writeValueWithResponse = async () => { throw writeError; };
  await assert.rejects(setProgramEnabled(connection, true), writeError);

  const readError = new Error("Status read failed");
  connection.enable.writeValueWithResponse = async () => {};
  connection.enable.readValue = async () => { throw readError; };
  await assert.rejects(setProgramEnabled(connection, false), readError);
});

test("missing or incompatible enable characteristic fails discovery cleanly", async () => {
  const missing = mockBluetooth({ enableDiscoveryError: new Error("Enable characteristic missing") });
  await assert.rejects(connectProgramDevice(missing.bluetooth, () => {}), /Enable characteristic missing/);
  assert.equal(missing.device.gatt.connected, false);

  const incompatible = mockBluetooth({ enableProperties: { write: false } });
  await assert.rejects(connectProgramDevice(incompatible.bluetooth, () => {}), /enable characteristic/);
  assert.equal(incompatible.device.gatt.connected, false);
});
