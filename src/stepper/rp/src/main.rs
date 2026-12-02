#![no_std]
#![no_main]

mod compiler;
mod math;
mod stepper;

extern crate alloc;
use embedded_alloc::LlffHeap as Heap;

use embassy_executor::Spawner;
use embassy_futures::join::join;
use embassy_futures::select::{Either, Either3, select, select3};
use embassy_futures::yield_now;
use embassy_rp::clocks::clk_sys_freq;
use embassy_rp::i2c::InterruptHandler;
use embassy_rp::i2c_slave::{Command as I2cCommand, Config, I2cSlave};
use embassy_rp::{dma, multicore, peripherals, pio};
use embassy_sync::blocking_mutex::raw::NoopRawMutex;
use embassy_sync::signal::Signal;
use fixed::types::U24F8;

use core::default::Default;

use panic_halt as _;

use stepper_esp::{Command, MAX_FRAME_BYTES, RP_I2C_ADDRESS};

#[global_allocator]
static HEAP: Heap = Heap::empty();

static COMPILER: compiler::Compiler = compiler::Compiler::new();
static mut CORE1_STACK: multicore::Stack<65536> = multicore::Stack::new();

embassy_rp::bind_interrupts!(struct Irqs {
    I2C0_IRQ => InterruptHandler<peripherals::I2C0>;
    PIO0_IRQ_0 => pio::InterruptHandler<peripherals::PIO0>;
    DMA_IRQ_0 => dma::InterruptHandler<peripherals::DMA_CH0>;
});

#[embassy_executor::main(
    executor = "embassy_rp::executor::Executor",
    entry = "cortex_m_rt::entry"
)]
async fn main(_spawner: Spawner) {
    unsafe {
        embedded_alloc::init!(HEAP, 256 * 1024);
    }

    let hal = embassy_rp::init(Default::default());

    let stack = unsafe { &mut *core::ptr::addr_of_mut!(CORE1_STACK) };
    multicore::spawn_core1(hal.CORE1, stack, || compiler::run(&COMPILER));

    let mut config = Config::default();
    config.addr = u16::from(RP_I2C_ADDRESS);
    config.general_call = false;
    config.sda_pullup = true;
    config.scl_pullup = true;

    let mut i2c = I2cSlave::new(hal.I2C0, hal.PIN_5, hal.PIN_4, Irqs, config);
    let mut frame = [0u8; MAX_FRAME_BYTES + 1];

    let mut pio = pio::Pio::new(hal.PIO0, Irqs);
    let mut dma = dma::Channel::new(hal.DMA_CH0, Irqs);
    let code = pio::program::pio_file!("pio/stepper.pio");
    let loaded = pio.common.load_program(&code.program);
    let step_pin = pio.common.make_pio_pin(hal.PIN_6);
    let dir_pin = pio.common.make_pio_pin(hal.PIN_7);

    let mut config = pio::Config::default();
    config.use_program(&loaded, &[&step_pin]);
    config.set_out_pins(&[&dir_pin]);
    config.clock_divider = U24F8::from_num(clk_sys_freq() as f32 / stepper::PIO_FREQ_HZ as f32);
    config.fifo_join = pio::FifoJoin::TxOnly;
    config.shift_out = pio::ShiftConfig {
        auto_fill: false,
        threshold: 32,
        direction: pio::ShiftDirection::Left,
    };

    pio.sm0.set_config(&config);
    pio.sm0.set_pin_dirs(pio::Direction::Out, &[&step_pin, &dir_pin]);
    stepper::stop(&mut pio.sm0, &step_pin, loaded.origin);

    let control = Signal::<NoopRawMutex, bool>::new();
    let receive = async {
        loop {
            match i2c.listen(&mut frame).await {
                Ok(I2cCommand::Write(len)) => match Command::decode(&frame[..len]) {
                    Ok(Command::Source(value)) => COMPILER.set_source(value),
                    Ok(Command::Enable(value)) => control.signal(value),
                    Err(_) => {}
                },
                _ => i2c.reset(),
            }

            yield_now().await;
        }
    };

    let playback = async {
        let mut active: Option<compiler::Program> = None;
        let mut enabled = false;

        loop {
            let event = match active.as_ref().filter(|_| enabled) {
                Some(program) => {
                    pio.sm0.set_enable(true);

                    select3(
                        control.wait(),
                        COMPILER.ready.wait(),
                        pio.sm0
                            .tx()
                            .dma_push(&mut dma, &program.instructions, false),
                    )
                    .await
                }
                None => match select(control.wait(), COMPILER.ready.wait()).await {
                    Either::First(value) => Either3::First(value),
                    Either::Second(program) => Either3::Second(program),
                },
            };

            match event {
                Either3::First(value) => {
                    stepper::stop(&mut pio.sm0, &step_pin, loaded.origin);
                    enabled = value;
                }
                Either3::Second(program) => {
                    stepper::stop(&mut pio.sm0, &step_pin, loaded.origin);

                    if active.as_ref().is_none_or(|current| {
                        program.revision.wrapping_sub(current.revision) as i32 > 0
                    }) {
                        active = Some(program);
                    }
                }
                Either3::Third(()) => {}
            }
        }
    };

    join(receive, playback).await;
}
