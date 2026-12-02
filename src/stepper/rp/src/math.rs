use core::time::Duration;

use crate::stepper::{Command, Direction, Instruction, PIO_DELAY_NS};

pub(crate) struct Function<F>(pub(crate) F);

#[derive(Debug)]
pub(crate) enum CompileError<E> {
    Evaluation(E),
    InvalidParameters,
    InvalidPosition,
    BufferFull,
    TooFast,
    DelayOutOfRange,
}

impl<F> Function<F> {
    pub(crate) fn compile<E>(
        &mut self,
        t0: f64,
        t1: f64,
        samples: usize,
        step_angle: f64,
        program: &mut [u32],
    ) -> Result<usize, CompileError<E>>
    where
        F: FnMut(f64) -> Result<f64, E>,
    {
        let dt = (t1 - t0) / samples as f64;
        if !t0.is_finite()
            || !t1.is_finite()
            || !dt.is_finite()
            || dt <= 0.0
            || samples == 0
            || !step_angle.is_finite()
            || step_angle <= 0.0
        {
            return Err(CompileError::InvalidParameters);
        }

        let f0 = (self.0)(t0).map_err(CompileError::Evaluation)?;

        let initial = libm::round(f0 / step_angle);
        if !initial.is_finite() || initial < i32::MIN as f64 || initial > i32::MAX as f64 {
            return Err(CompileError::InvalidPosition);
        }

        let mut position = initial as i32;
        let mut elapsed_ticks = 0;
        let mut i = 0;

        for sample in 1..=samples {
            let t = t0 + dt * sample as f64;
            let value = (self.0)(t).map_err(CompileError::Evaluation)?;

            let target = libm::round(value / step_angle);
            if !target.is_finite() || target < i32::MIN as f64 || target > i32::MAX as f64 {
                return Err(CompileError::InvalidPosition);
            }

            let target = target as i32;
            let df = i64::from(target) - i64::from(position);
            let n = df.unsigned_abs();

            let deadline = libm::round((t - t0) * 1_000_000_000.0 / PIO_DELAY_NS as f64);
            if !deadline.is_finite() || deadline < 0.0 || deadline >= u64::MAX as f64 {
                return Err(CompileError::DelayOutOfRange);
            }

            let deadline = deadline as u64;
            let ticks = deadline
                .checked_sub(elapsed_ticks)
                .ok_or(CompileError::DelayOutOfRange)?;

            let count = n.max(1);
            if count > (program.len() - i) as u64 {
                return Err(CompileError::BufferFull);
            }

            if ticks < count {
                return Err(CompileError::TooFast);
            }
            if ticks.div_ceil(count) > 0x3FFF_FFFF {
                return Err(CompileError::DelayOutOfRange);
            }

            if n == 0 {
                program[i] = Instruction::new(
                    Command::Hold,
                    Duration::from_nanos(ticks * PIO_DELAY_NS as u64).into(),
                )
                .into();

                i += 1;
            } else {
                let dir = if df < 0 {
                    Direction::Clockwise
                } else {
                    Direction::CounterClockwise
                };

                for j in 0..n {
                    let d = ticks / n + u64::from(j < ticks % n);

                    program[i] = Instruction::new(
                        Command::Step(dir.clone()),
                        Duration::from_nanos(d * PIO_DELAY_NS as u64).into(),
                    )
                    .into();

                    i += 1;
                }
            }

            position = target;
            elapsed_ticks = deadline;
        }

        Ok(i)
    }
}
