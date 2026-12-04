#![no_std]

pub const CTRL_I2C_ADDR: u8 = 0x42;
pub const MAX_SOURCE_BYTES: usize = 512;
pub const MAX_FRAME_BYTES: usize = 3 + MAX_SOURCE_BYTES;

#[derive(Debug)]
pub enum Command<'a> {
    Source(&'a str),
    Enable(bool),
}

#[derive(Debug)]
pub enum ProtocolError {
    InvalidLength,
    InvalidValue,
}

impl<'a> Command<'a> {
    pub fn encode(&self, frame: &mut [u8]) -> Result<usize, ProtocolError> {
        let mut enable = [0u8; 1];
        let (opcode, payload) = match self {
            Self::Source(source) => (0x01, source.as_bytes()),
            Self::Enable(value) => {
                enable[0] = u8::from(*value);
                (0x02, enable.as_slice())
            }
        };

        let len = 3 + payload.len();
        if payload.len() > MAX_SOURCE_BYTES || frame.len() < len {
            return Err(ProtocolError::InvalidLength);
        }

        frame[0] = opcode;
        frame[1..3].copy_from_slice(&(payload.len() as u16).to_le_bytes());
        frame[3..len].copy_from_slice(payload);

        Ok(len)
    }

    pub fn decode(frame: &'a [u8]) -> Result<Self, ProtocolError> {
        if frame.len() < 3 || frame.len() > MAX_FRAME_BYTES {
            return Err(ProtocolError::InvalidLength);
        }

        let len = u16::from_le_bytes([frame[1], frame[2]]) as usize;
        if frame.len() != 3 + len {
            return Err(ProtocolError::InvalidLength);
        }

        let payload = &frame[3..];
        match frame[0] {
            0x01 => {
                let source = core::str::from_utf8(payload)
                    .map_err(|_| ProtocolError::InvalidValue)?;

                Ok(Self::Source(source))
            }
            0x02 => match payload {
                [0] => Ok(Self::Enable(false)),
                [1] => Ok(Self::Enable(true)),
                [_] => Err(ProtocolError::InvalidValue),
                _ => Err(ProtocolError::InvalidLength),
            },
            _ => Err(ProtocolError::InvalidValue),
        }
    }
}
