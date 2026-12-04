#![no_std]
#![no_main]

mod compiler;
mod math;
mod stepper;

extern crate alloc;
use embedded_alloc::LlffHeap as Heap;

use embassy_executor::Spawner;
use embassy_rp::i2c::InterruptHandler;
use embassy_rp::i2c_slave::{Config, I2cSlave};
use embassy_rp::{dma, peripherals, pio};

use core::default::Default;
use panic_halt as _;
use dyno::{MAX_FRAME_BYTES, CTRL_I2C_ADDR};

embassy_rp::bind_interrupts!(struct Irqs {
    I2C0_IRQ => InterruptHandler<peripherals::I2C0>;
    PIO0_IRQ_0 => pio::InterruptHandler<peripherals::PIO0>;
    DMA_IRQ_0 => dma::InterruptHandler<peripherals::DMA_CH0>;
});

#[global_allocator]
static HEAP: Heap = Heap::empty();

#[embassy_executor::main(
    executor = "embassy_rp::executor::Executor",
    entry = "cortex_m_rt::entry"
)]
async fn main(_spawner: Spawner) {
    unsafe {
        embedded_alloc::init!(HEAP, 256 * 1024);
    }

    let hal = embassy_rp::init(Default::default());

    let mut stepper = stepper::Instance::new(
        pio::Pio::new(hal.PIO0, Irqs),
        dma::Channel::new(hal.DMA_CH0, Irqs),
        hal.PIN_6,
        hal.PIN_7,
    );

    let mut config = Config::default();
    config.addr = u16::from(CTRL_I2C_ADDR);
    config.general_call = false;
    config.sda_pullup = true;
    config.scl_pullup = true;

    let mut _i2c = I2cSlave::new(hal.I2C0, hal.PIN_5, hal.PIN_4, Irqs, config);
    let mut _frame = [0u8; MAX_FRAME_BYTES + 1];

    loop {
        stepper.run().await;
    }
}
