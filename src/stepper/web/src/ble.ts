export const PROGRAM_SERVICE_UUID = "67add0ef-ab56-4315-864c-89af876ae2cc";
export const PROGRAM_SOURCE_UUID = "6b16de00-4aec-48ed-8c02-c44ef7a83cea";
export const PROGRAM_ENABLE_UUID = "a460cb64-9cb3-4b05-862a-bf8d1b69a481";
export const MAX_SOURCE_BYTES = 512;

export interface ProgramConnection {
  device: BluetoothDevice;
  source: BluetoothRemoteGATTCharacteristic;
  enable: BluetoothRemoteGATTCharacteristic;
  disconnect(): void;
}

export async function readProgramEnabled(connection: ProgramConnection): Promise<boolean> {
  if (!connection.device.gatt?.connected) {
    throw new Error("Device disconnected. Reconnect before checking status.");
  }

  const value = await connection.enable.readValue();
  if (!connection.device.gatt.connected) {
    throw new Error("Device disconnected while checking status.");
  }
  if (value.byteLength !== 1 || value.getUint8(0) > 1) {
    throw new Error("Device returned an invalid enable value; expected one byte containing 0 or 1.");
  }

  return value.getUint8(0) === 1;
}

export async function setProgramEnabled(connection: ProgramConnection, enabled: boolean): Promise<boolean> {
  if (!connection.device.gatt?.connected) {
    throw new Error("Device disconnected. Reconnect before running or stopping the script.");
  }

  await connection.enable.writeValueWithResponse(new Uint8Array([enabled ? 1 : 0]));
  // Report the device's actual flag, not just the requested state.
  return readProgramEnabled(connection);
}

export async function sendProgramSource(connection: ProgramConnection, source: string): Promise<number> {
  const bytes = new TextEncoder().encode(source);
  if (bytes.byteLength > MAX_SOURCE_BYTES) {
    throw new Error("Program source exceeds the 512-byte UTF-8 limit.");
  }
  if (!connection.device.gatt?.connected) {
    throw new Error("Device disconnected. Reconnect before sending the program.");
  }

  // One complete value: separate writes would replace, not append to, src.
  await connection.source.writeValueWithResponse(bytes);
  if (!connection.device.gatt.connected) {
    throw new Error("Device disconnected while sending. Reconnect and read back to check the stored source.");
  }

  return bytes.byteLength;
}

export async function readProgramSource(connection: ProgramConnection): Promise<string> {
  if (!connection.device.gatt?.connected) {
    throw new Error("Device disconnected. Reconnect before reading the program.");
  }

  const value = await connection.source.readValue();
  if (!connection.device.gatt.connected) {
    throw new Error("Device disconnected while reading the program.");
  }
  if (value.byteLength > MAX_SOURCE_BYTES) {
    throw new Error("Device source exceeds the 512-byte limit.");
  }

  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(value);
  } catch {
    throw new Error("Device source is not valid UTF-8. The editor was not changed.");
  }
}

export async function connectProgramDevice(
  bluetooth: Bluetooth,
  onDisconnected: () => void,
): Promise<ProgramConnection> {
  let device: BluetoothDevice;
  try {
    device = await bluetooth.requestDevice({
      filters: [{ services: [PROGRAM_SERVICE_UUID] }],
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "NotFoundError") {
      throw new Error("No device selected. Choose Connect device to try again.");
    }
    throw error;
  }

  let ready = false;
  const handleDisconnect = (): void => {
    device.removeEventListener("gattserverdisconnected", handleDisconnect);
    if (ready) {
      onDisconnected();
    }
  };

  device.addEventListener("gattserverdisconnected", handleDisconnect);

  try {
    if (!device.gatt) {
      throw new Error("This device does not provide a Bluetooth GATT server.");
    }

    const server = await device.gatt.connect();
    const service = await server.getPrimaryService(PROGRAM_SERVICE_UUID);
    const source = await service.getCharacteristic(PROGRAM_SOURCE_UUID);
    if (!source.properties.read || !source.properties.write) {
      throw new Error("The program source characteristic must support reading and writing.");
    }
    const enable = await service.getCharacteristic(PROGRAM_ENABLE_UUID);
    if (!enable.properties.read || !enable.properties.write) {
      throw new Error("The program enable characteristic must support reading and writing.");
    }
    if (!server.connected) {
      throw new Error("The device disconnected during discovery. Please reconnect.");
    }

    ready = true;
    return {
      device,
      source,
      enable,
      disconnect() {
        device.removeEventListener("gattserverdisconnected", handleDisconnect);
        device.gatt?.disconnect();
      },
    };
  } catch (error) {
    device.removeEventListener("gattserverdisconnected", handleDisconnect);
    device.gatt?.disconnect();
    throw error;
  }
}
