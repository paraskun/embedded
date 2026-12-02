use core::convert::Into;
use core::time::Duration;

use embassy_rp::gpio::Level;
use embassy_rp::pio::{Instance, Pin, StateMachine};

pub(crate) const PIO_FREQ_HZ: u32 = 2_000_000;
const PIO_CLOCK_PERIOD_NS: u32 = 1_000_000_000 / PIO_FREQ_HZ;
const PIO_CLOCKS_PER_DELAY: u32 = 20;
pub(crate) const PIO_DELAY_NS: u32 = PIO_CLOCK_PERIOD_NS * PIO_CLOCKS_PER_DELAY;

pub(crate) fn stop<'d, P: Instance, const SM: usize>(
    sm: &mut StateMachine<'d, P, SM>,
    step_pin: &Pin<'d, P>,
    origin: u8,
) {
    sm.set_enable(false);
    sm.clear_fifos();
    sm.restart();
    sm.clkdiv_restart();
    sm.set_pins(Level::Low, &[step_pin]);

    unsafe { sm.exec_jmp(origin) };
}

#[derive(Clone)]
pub(crate) enum Direction {
    Clockwise,
    CounterClockwise,
}

pub(crate) enum Command {
    Step(Direction),
    Hold,
}

#[derive(Clone)]
pub(crate) struct Delay {
    value: u32,
}

impl Into<Delay> for Duration {
    fn into(self) -> Delay {
        let ticks = self.as_nanos() / PIO_DELAY_NS as u128;
        assert!(ticks > 0 && ticks <= 0x3FFF_FFFF, "delay is out of range");
        Delay {
            value: ticks as u32,
        }
    }
}

pub(crate) struct Instruction {
    command: Command,
    delay: Delay,
}

impl Instruction {
    pub(crate) fn new(command: Command, delay: Delay) -> Self {
        Self { command, delay }
    }
}

impl Into<u32> for Instruction {
    fn into(self) -> u32 {
        let cmd = match self.command {
            Command::Step(Direction::CounterClockwise) => 0b01,
            Command::Step(Direction::Clockwise) => 0b00,
            Command::Hold => 0b10,
        };

        (cmd << 30) | (self.delay.value & 0x3FFF_FFFF)
    }
}
