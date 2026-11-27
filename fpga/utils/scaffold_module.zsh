#!/usr/bin/env zsh
emulate -LR zsh
setopt ERR_EXIT NO_UNSET PIPE_FAIL

if [[ ${1-} == -- ]]; then
    shift
fi
if (( $# != 1 )) || [[ ! $1 =~ ^[a-zA-Z_][a-zA-Z0-9_]*:[a-zA-Z_][a-zA-Z0-9_]*$ ]]; then
    printf 'Expected a group:module name, got %q\n' "${1-}" >&2
    exit 2
fi

name=$1
group=${name%%:*}
module=${name#*:}
if [[ $group == out || $group == utils ]]; then
    printf '%s is reserved for FPGA tooling\n' "$group" >&2
    exit 1
fi

root=${0:A:h:h}
cd -- "$root"
mkdir -p -- .task
exec {lock_fd}>> .task/scaffold.lock
flock -x "$lock_fd"

module_dir=$group/$module
group_taskfile=$group/Taskfile.yml
if [[ -e $module_dir || -L $module_dir || -e $group/$module.sv ]]; then
    printf 'Module %q already exists\n' "$name" >&2
    exit 1
fi

add_include() {
    local taskfile=$1 key=$2 target=$3 metadata
    local -a fields

    metadata=$(FPGA_INCLUDE=$key yq -r \
        'has("includes"), (.includes | tag), (.includes | style), (.includes | key | line), (.includes | has(strenv(FPGA_INCLUDE)))' \
        "$taskfile")
    fields=("${(@f)metadata}")
    if [[ ${fields[1]} == false ]]; then
        cat -- "$taskfile"
        printf "\nincludes:\n  '%s': %s\n" "$key" "$target"
    elif [[ ${fields[2]} != '!!map' || ${fields[3]} == flow ]]; then
        printf "%s: expected a block mapping under 'includes'\n" "$taskfile" >&2
        return 1
    elif [[ ${fields[5]} == true ]]; then
        printf '%s already includes %q\n' "$taskfile" "$key" >&2
        return 1
    else
        awk -v line="${fields[4]}" -v entry="  '$key': $target" \
            '{ print } NR == line { print entry }' "$taskfile"
    fi
}

staging=$(mktemp -d .task/scaffold.XXXXXX)
group_created=false
module_installed=false
group_updated=false
committed=false

cleanup() {
    if ! $committed; then
        if $group_updated; then
            if [[ -f $staging/group.previous ]]; then
                mv -f -- "$staging/group.previous" "$group_taskfile"
            else
                rm -f -- "$group_taskfile"
            fi
        fi
        if $module_installed; then
            rm -f -- "$module_dir/$module.sv" "$module_dir/tb_$module.sv" "$module_dir/Taskfile.yml"
            rmdir -- "$module_dir"
        fi
        if $group_created; then
            rmdir -- "$group"
        fi
    fi
    rm -rf -- "$staging"
}

trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

if [[ -f $group_taskfile ]]; then
    cp -p -- "$group_taskfile" "$staging/group.previous"
    cp -p -- "$group_taskfile" "$staging/group.next"
    group_source=$staging/group.previous
else
    group_source=$staging/group.template
    printf "version: '3'\n" > "$group_source"
fi
add_include "$group_source" "$module" "$module/Taskfile.yml" > "$staging/group.next"

registered=$(FPGA_INCLUDE=$group yq -r '.includes | has(strenv(FPGA_INCLUDE))' Taskfile.yml)
if [[ $registered == false ]]; then
    cp -p -- Taskfile.yml "$staging/root.next"
    add_include Taskfile.yml "$group" "$group/Taskfile.yml" > "$staging/root.next"
fi

mkdir -- "$staging/module"
# Escaped identifiers also allow names that are SystemVerilog keywords.
cat > "$staging/module/$module.sv" <<EOF
\`timescale 1ns / 1ps

module \\$module (
    input  logic i,
    output wire  o
);
    assign o = i;
endmodule
EOF

cat > "$staging/module/tb_$module.sv" <<EOF
\`timescale 1ns / 1ps

module tb_$module;
    logic i = 0;
    wire o;

    \\$module DUT(.i(i), .o(o));

    initial begin
        \$dumpfile("sim.vcd");
        \$dumpvars(0, tb_$module);

        #10 i = 1;
        #10 \$finish;
    end
endmodule
EOF

cat > "$staging/module/Taskfile.yml" <<EOF
version: '3'

vars:
  MODULE_DEPS: ''

includes:
  simulation:
    taskfile: '{{.FPGA_UTILS_DIR | default "../../utils"}}/simulation.yml'
    flatten: true
    vars:
      MODULE: $name
EOF

if [[ ! -d $group ]]; then
    mkdir -- "$group"
    group_created=true
fi
mv -- "$staging/module" "$module_dir"
module_installed=true
mv -f -- "$staging/group.next" "$group_taskfile"
group_updated=true
if [[ -f $staging/root.next ]]; then
    mv -f -- "$staging/root.next" Taskfile.yml
fi
committed=true

printf "Created %s. Run 'task %s:waveform' from fpga/ to try it.\n" "$module_dir" "$name"
