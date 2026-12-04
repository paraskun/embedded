use core::time::Duration;

use heapless::Vec;

use crate::math::Function;
use crate::stepper::{Command, Delay, Instruction, MAX_INSTRUCTIONS};

const MAX_TIMESTAMPS: usize = MAX_INSTRUCTIONS + 1;

pub fn compile_source(source: &str) -> Option<Vec<Instruction, MAX_INSTRUCTIONS>> {
    let mut engine = rhai::Engine::new();
    engine
        .register_fn("sin", libm::sin)
        .register_fn("cos", libm::cos);

    let ast = engine.compile(source).ok()?;
    if !ast
        .iter_functions()
        .any(|function| function.name == "f" && function.params.len() == 1)
    {
        return None;
    }

    let mut scope = rhai::Scope::new();
    let _ = engine
        .eval_ast_with_scope::<rhai::Dynamic>(&mut scope, &ast)
        .ok()?;

    let number = |name: &str| {
        scope
            .get_value::<f64>(name)
            .or_else(|| scope.get_value::<rhai::INT>(name).map(|value| value as f64))
    };

    let (t0, t1) = (number("t0")?, number("t1")?);
    let samples = usize::try_from(scope.get_value::<rhai::INT>("samples")?).ok()?;
    let span = t1 - t0;
    if !t0.is_finite()
        || !t1.is_finite()
        || !span.is_finite()
        || span <= 0.0
        || samples == 0
        || samples > MAX_INSTRUCTIONS
    {
        return None;
    }

    let mut timeline = Vec::<f64, MAX_TIMESTAMPS>::new();

    for sample in 0..=samples {
        let t = if sample == samples {
            t1
        } else {
            t0 + span * (sample as f64 / samples as f64)
        };

        timeline.push(t).ok()?;
    }

    let mut function = Function(|t: f64| {
        engine.call_fn_with_options::<f64>(
            rhai::CallFnOptions::new().eval_ast(false),
            &mut scope,
            &ast,
            "f",
            (t,),
        )
    });

    let delay: Delay = Duration::from_secs(1).try_into().ok()?;
    let mut program = Vec::<Instruction, MAX_INSTRUCTIONS>::new();
    program
        .resize_with(MAX_INSTRUCTIONS, || Instruction::new(Command::Hold, delay.clone()))
        .ok()?;

    let len = function.compile(&timeline, &mut program).ok()?;

    program.truncate(len);

    Some(program)
}
