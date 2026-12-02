use alloc::{string::String, vec, vec::Vec};
use core::cell::RefCell;
use core::sync::atomic::{AtomicU32, Ordering};

use embassy_sync::blocking_mutex::{Mutex, raw::CriticalSectionRawMutex};
use embassy_sync::signal::Signal;

use crate::math::Function;

pub(crate) struct Program {
    pub(crate) revision: u32,
    pub(crate) instructions: Vec<u32>,
}

pub(crate) struct Compiler {
    source: Mutex<CriticalSectionRawMutex, RefCell<String>>,
    revision: AtomicU32,
    pub(crate) ready: Signal<CriticalSectionRawMutex, Program>,
}

impl Compiler {
    pub(crate) const fn new() -> Self {
        Self {
            source: Mutex::new(RefCell::new(String::new())),
            revision: AtomicU32::new(0),
            ready: Signal::new(),
        }
    }

    pub(crate) fn set_source(&self, value: &str) {
        self.source.lock(|source| {
            let mut source = source.borrow_mut();
            source.clear();
            source.push_str(value);

            self.revision.fetch_add(1, Ordering::Release);
        });

        cortex_m::asm::sev();
    }

    fn is_current(&self, revision: u32) -> bool {
        self.revision.load(Ordering::Acquire) == revision
    }
}

pub(crate) fn run(compiler: &'static Compiler) -> ! {
    let mut engine = rhai::Engine::new();
    engine
        .register_fn("sin", libm::sin)
        .register_fn("cos", libm::cos);

    let mut previous = 0;

    loop {
        if compiler.is_current(previous) {
            cortex_m::asm::wfe();
            continue;
        }

        let (revision, source) = compiler.source.lock(|source| {
            (
                compiler.revision.load(Ordering::Acquire),
                source.borrow().clone(),
            )
        });

        previous = revision;
        engine
            .on_progress(move |_| (!compiler.is_current(revision)).then_some(rhai::Dynamic::UNIT));

        let Some(instructions) = compile_source(&engine, &source, compiler, revision) else {
            continue;
        };

        compiler.source.lock(|_| {
            if compiler.is_current(revision) {
                compiler.ready.signal(Program {
                    revision,
                    instructions,
                });
            }
        });
    }
}

fn compile_source(
    engine: &rhai::Engine,
    source: &str,
    compiler: &Compiler,
    revision: u32,
) -> Option<Vec<u32>> {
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
    let mut function = Function(|t: f64| {
        if !compiler.is_current(revision) {
            return Err(rhai::EvalAltResult::ErrorTerminated(
                rhai::Dynamic::UNIT,
                rhai::Position::NONE,
            )
            .into());
        }

        engine.call_fn_with_options::<f64>(
            rhai::CallFnOptions::new().eval_ast(false),
            &mut scope,
            &ast,
            "f",
            (t,),
        )
    });

    let mut program = vec![0; 4096];
    let len = function.compile(t0, t1, 1000, 0.225, &mut program).ok()?;

    program.truncate(len);

    Some(program)
}
