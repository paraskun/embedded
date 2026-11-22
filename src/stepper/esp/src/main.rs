#![no_std]
#![no_main]

use embassy_executor::Spawner;
use embassy_futures::select::{Either, select};

use esp_backtrace as _;
use esp_hal::{clock::CpuClock, i2c, time::Rate, timer::timg::TimerGroup};
use esp_println as _;
use esp_radio::ble::controller::BleConnector;

use trouble_host::prelude::*;

esp_bootloader_esp_idf::esp_app_desc!();

#[gatt_server]
struct Server {
    program: ProgramService,
}

#[gatt_service(uuid = ProgramService::SVC_UUID)]
struct ProgramService {
    #[characteristic(
       uuid = ProgramService::SRC_UUID,
       read,
       write,
    )]
    src: heapless::Vec<u8, 512>,

    #[characteristic(
       uuid = ProgramService::ENABLE_UUID,
       read,
       write,
    )]
    enable: bool,
}

impl ProgramService {
    const SVC_UUID: Uuid = uuid!("67add0ef-ab56-4315-864c-89af876ae2cc");
    const SRC_UUID: Uuid = uuid!("6b16de00-4aec-48ed-8c02-c44ef7a83cea");
    const ENABLE_UUID: Uuid = uuid!("a460cb64-9cb3-4b05-862a-bf8d1b69a481");
}

#[esp_rtos::main]
async fn main(_spawner: Spawner) {
    let hal = esp_hal::init(esp_hal::Config::default().with_cpu_clock(CpuClock::max()));
    esp_alloc::heap_allocator!(size: 72 * 1024);

    let tg = TimerGroup::new(hal.TIMG0);
    esp_rtos::start(tg.timer0, hal.FROM_CPU_INTR0);

    let _i2c = i2c::master::I2c::new(
        hal.I2C0,
        i2c::master::Config::default().with_frequency(Rate::from_khz(100)),
    )
    .unwrap()
    .with_sda(hal.GPIO4)
    .with_scl(hal.GPIO5)
    .into_async();

    let connector = BleConnector::new(hal.BT, Default::default()).unwrap();
    let controller: ExternalController<_, 20> = ExternalController::new(connector);
    let mut resources: HostResources<_, DefaultPacketPool, 1, 2> = HostResources::new();
    let stack = trouble_host::new(controller, &mut resources).build();
    let mut runner = stack.runner();

    let server = Server::new_with_config(GapConfig::Peripheral(PeripheralConfig {
        name: "ESP32-C3",
        appearance: &appearance::motorized_device::GENERIC_MOTORIZED_DEVICE,
    }))
    .unwrap();

    esp_println::println!("Program source handle: {}", server.program.src.handle);

    match select(runner.run(), serve(&stack, &server)).await {
        Either::First(result) => panic!("BLE runner stopped: {:?}", result),
        Either::Second(()) => unreachable!(),
    }
}

async fn serve<C: Controller>(stack: &Stack<'_, C, DefaultPacketPool>, server: &Server<'_>) {
    let mut peripheral = stack.peripheral();
    let mut adv_data = [0u8; 31];
    let adv_len = AdStructure::encode_slice(
        &[
            AdStructure::Flags(LE_GENERAL_DISCOVERABLE | BR_EDR_NOT_SUPPORTED),
            AdStructure::CompleteServiceUuids128(&[ProgramService::SVC_UUID
                .as_raw()
                .try_into()
                .unwrap()]),
        ],
        &mut adv_data,
    )
    .unwrap();

    let mut scan_data = [0u8; 31];
    let scan_len = AdStructure::encode_slice(
        &[AdStructure::CompleteLocalName(b"ESP32-C3")],
        &mut scan_data,
    )
    .unwrap();

    loop {
        let connection = async {
            let advertiser = peripheral
                .advertise(
                    &Default::default(),
                    Advertisement::ConnectableScannableUndirected {
                        adv_data: &adv_data[..adv_len],
                        scan_data: &scan_data[..scan_len],
                    },
                )
                .await?;

            Ok::<_, BleHostError<C::Error>>(
                advertiser.accept().await?.with_attribute_server(server)?,
            )
        }
        .await;

        let connection = match connection {
            Ok(connection) => connection,
            Err(error) => {
                esp_println::println!("BLE connection failed: {:?}", error);
                embassy_time::Timer::after_millis(100).await;
                continue;
            }
        };

        loop {
            match connection.next().await {
                GattConnectionEvent::Disconnected { .. } => break,
                GattConnectionEvent::Gatt { event } => match event.accept() {
                    Ok(reply) => {
                        let atr = server.get(&server.program.src).unwrap();
                        let raw = atr.as_slice();
                        let src: &str = core::str::from_utf8(&raw).unwrap();

                        esp_println::println!("src:\n{}", src);
                        esp_println::println!("enable: {}",
                            server.get(&server.program.enable).unwrap());

                        reply.send().await
                    },
                    Err(error) => esp_println::println!("GATT request failed: {:?}", error),
                },
                _ => {}
            }
        }
    }
}
