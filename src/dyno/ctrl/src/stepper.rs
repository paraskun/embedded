use core::convert::{Into, TryInto};
use core::time::Duration;

use embassy_rp::clocks::clk_sys_freq;
use embassy_rp::dma::Transfer;
use embassy_rp::gpio::Level;
use embassy_rp::pio::{Pin, StateMachine};
use embassy_rp::{Peri, dma, pio};
use fixed::types::U24F8;

pub const STEP_ANGLE: f64 = 0.225;
pub const MAX_INSTRUCTIONS: usize = 1024;

const PIO_FREQ_HZ: u32 = 2_000_000;
const PIO_CLOCK_PERIOD_NS: u32 = 1_000_000_000 / PIO_FREQ_HZ;
const PIO_CLOCKS_PER_DELAY: u32 = 20;
const PIO_DELAY_NS: u32 = PIO_CLOCK_PERIOD_NS * PIO_CLOCKS_PER_DELAY;

#[derive(Clone)]
pub enum Direction {
    Clockwise,
    CounterClockwise,
}

pub enum Command {
    Step(Direction),
    Hold,
}

#[derive(Clone)]
pub struct Delay {
    value: u32,
}

impl TryInto<Delay> for Duration {
    type Error = &'static str;

    fn try_into(self) -> Result<Delay, Self::Error> {
        let ticks = self.as_nanos() / PIO_DELAY_NS as u128;
        if !(ticks > 0 && ticks <= 0x3FFF_FFFF) {
            return Err("delay is out of range");
        }

        Ok(Delay {
            value: ticks as u32,
        })
    }
}

pub struct Instruction {
    command: Command,
    delay: Delay,
}

impl Instruction {
    pub fn new(command: Command, delay: Delay) -> Self {
        Self { command, delay }
    }
}

impl Into<u32> for &Instruction {
    fn into(self) -> u32 {
        let cmd = match self.command {
            Command::Step(Direction::CounterClockwise) => 0b01,
            Command::Step(Direction::Clockwise) => 0b00,
            Command::Hold => 0b10,
        };

        (cmd << 30) | (self.delay.value & 0x3FFF_FFFF)
    }
}

pub struct Program<'a> {
    src: &'a [Instruction],
}

struct CompiledProgram {
    src: heapless::Vec<u32, MAX_INSTRUCTIONS>,
}

impl Default for CompiledProgram {
    fn default() -> Self {
        Self { src: heapless::Vec::new() }
    }
}

pub struct Instance<'a, PIO: pio::Instance> {
    sm: StateMachine<'a, PIO, 0>,
    dma: dma::Channel<'a>,
    s_pio_pin: Pin<'a, PIO>,
    d_pio_pin: Pin<'a, PIO>,
    origin: u8,
    program: CompiledProgram,
}

impl<'a, PIO: pio::Instance> Instance<'a, PIO> {
    pub fn new(
        pio: pio::Pio<'a, PIO>,
        dma: dma::Channel<'a>,
        s_pin: Peri<'a, impl pio::PioPin>,
        d_pin: Peri<'a, impl pio::PioPin>
    ) -> Self {
        let pio::Pio { mut common, mut sm0, .. } = pio;

        let code = pio::program::pio_file!("pio/stepper.pio");
        let loaded = common.load_program(&code.program);
        let s_pio_pin = common.make_pio_pin(s_pin);
        let d_pio_pin = common.make_pio_pin(d_pin);

        let mut config = pio::Config::default();
        config.use_program(&loaded, &[&s_pio_pin]);
        config.set_out_pins(&[&d_pio_pin]);
        config.clock_divider = U24F8::from_num(clk_sys_freq() as f32 / PIO_FREQ_HZ as f32);
        config.fifo_join = pio::FifoJoin::TxOnly;
        config.shift_out = pio::ShiftConfig {
            auto_fill: false,
            threshold: 32,
            direction: pio::ShiftDirection::Left,
        };

        sm0.set_config(&config);
        sm0.set_pin_dirs(pio::Direction::Out, &[&s_pio_pin, &d_pio_pin]);
        sm0.set_enable(false);

        Instance {
            sm: sm0,
            dma,
            s_pio_pin,
            d_pio_pin,
            origin: loaded.origin,
            program: CompiledProgram::default(),
        }
    }

    pub fn run(&mut self) -> Transfer<'_> {
        self.sm.tx().dma_push(&mut self.dma, &self.program.src, false)
    }

    pub fn load(&mut self, program: &'a Program) -> Result<(), &'static str> {
        self.program.src.clear();

        for instruction in program.src.iter() {
            self.program.src.push(instruction.into())
                .map_err(|_| "program is too long")?;
        }

        self.reset();

        Ok(())
    }

    fn reset(&mut self) {
        self.sm.set_enable(false);
        self.sm.clear_fifos();
        self.sm.restart();
        self.sm.clkdiv_restart();
        self.sm.set_pins(Level::Low, &[&self.s_pio_pin]);

        unsafe { self.sm.exec_jmp(self.origin) };
    }
}