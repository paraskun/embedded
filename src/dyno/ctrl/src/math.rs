use core::time::Duration;

use crate::stepper::{Direction, Command, Instruction, STEP_ANGLE};

pub struct Function<F>(pub F);

#[derive(Debug)]
pub enum CompileError<E> {
    Evaluation(E),
    InvalidParameters,
    InvalidPosition,
    BufferFull,
    TooFast,
    DelayOutOfRange,
}

impl<F> Function<F> {
    pub fn compile<E>(
        &mut self,
        timeline: &[f64],
        program: &mut [Instruction],
    ) -> Result<usize, CompileError<E>>
    where
        F: FnMut(f64) -> Result<f64, E>,
    {
        if timeline.len() < 2
            || timeline.iter().any(|t| !t.is_finite())
            || timeline.windows(2).any(|pair| pair[1] <= pair[0])
        {
            return Err(CompileError::InvalidParameters);
        }

        let t0 = timeline[0];
        let f0 = (self.0)(t0).map_err(CompileError::Evaluation)?;

        let initial = libm::round(f0 / STEP_ANGLE);
        if !initial.is_finite() || initial < i32::MIN as f64 || initial > i32::MAX as f64 {
            return Err(CompileError::InvalidPosition);
        }

        let mut position = initial as i32;
        let mut elapsed = Duration::ZERO;
        let mut i = 0;

        for &t in &timeline[1..] {
            let value = (self.0)(t).map_err(CompileError::Evaluation)?;

            let target = libm::round(value / STEP_ANGLE);
            if !target.is_finite() || target < i32::MIN as f64 || target > i32::MAX as f64 {
                return Err(CompileError::InvalidPosition);
            }

            let target = target as i32;
            let df = i64::from(target) - i64::from(position);
            let n = df.unsigned_abs();

            let deadline = Duration::try_from_secs_f64(t - t0)
                .map_err(|_| CompileError::DelayOutOfRange)?;
            let duration = deadline
                .checked_sub(elapsed)
                .ok_or(CompileError::DelayOutOfRange)?;

            let count = n.max(1);
            if count > (program.len() - i) as u64 {
                return Err(CompileError::BufferFull);
            }

            if duration.as_nanos() < count as u128 {
                return Err(CompileError::TooFast);
            }

            if n == 0 {
                program[i] = Instruction::new(
                    Command::Hold,
                    duration.try_into().map_err(|_| CompileError::DelayOutOfRange)?,
                );

                i += 1;
            } else {
                let dir = if df < 0 {
                    Direction::Clockwise
                } else {
                    Direction::CounterClockwise
                };

                let delay = duration / n as u32;
                let remainder = (duration.as_nanos() % n as u128) as u64;

                for j in 0..n {
                    let d = delay + Duration::from_nanos(u64::from(j < remainder));

                    program[i] = Instruction::new(
                        Command::Step(dir.clone()),
                        d.try_into().map_err(|_| CompileError::DelayOutOfRange)?,
                    );

                    i += 1;
                }
            }

            position = target;
            elapsed = deadline;
        }

        Ok(i)
    }
}
