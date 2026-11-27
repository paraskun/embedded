#!/usr/bin/env zsh
emulate -LR zsh
setopt ERR_EXIT NO_UNSET PIPE_FAIL

root=${0:A:h:h}
mode=list
stage_dir=
case ${1-} in
    --testbench)
        mode=$1
        shift
        ;;
    --stage-memory|--stage-package)
        if (( $# != 3 )) || [[ ! -d $2 ]]; then
            printf '%s requires an existing directory and a module name\n' "$1" >&2
            exit 2
        fi
        mode=$1
        stage_dir=$2
        shift 2
        ;;
esac
if (( $# != 1 )); then
    printf 'Usage: %s [--testbench | --stage-memory DIRECTORY | --stage-package DIRECTORY] group:module\n' "${0##*/}" >&2
    exit 2
fi

typeset -A resolved=() visiting=()
typeset -a stack=() sources=()

visit() {
    local module=$1 group name directory source taskfile metadata dependency dependency_words
    local IFS=$' \t\r\n'
    local -a fields dependencies=()

    if [[ ! $module =~ ^[a-zA-Z0-9_]+:[a-zA-Z0-9_]+$ ]]; then
        printf 'Expected a group:module name, got %q\n' "$module" >&2
        return 1
    fi
    if (( ${+resolved[$module]} )); then
        return
    fi
    if (( ${+visiting[$module]} )); then
        printf 'Dependency cycle: %s -> %s\n' "${(j: -> :)stack}" "$module" >&2
        return 1
    fi

    group=${module%%:*}
    name=${module#*:}
    directory=$group/$name
    if [[ $group == "$name" && ! -d $root/$directory ]]; then
        directory=$group
    fi
    source=$directory/$name.sv
    if [[ ! -f $root/$source ]]; then
        {
            printf 'Unknown module %q' "$module"
            if (( ${#stack[@]} )); then
                printf ' (required by %s)' "${stack[-1]}"
            fi
            printf ': missing %s\n' "$source"
        } >&2
        return 1
    fi

    taskfile=$root/$directory/Taskfile.yml
    metadata=$(yq -r '(.vars | has("MODULE_DEPS")), (.vars.MODULE_DEPS | tag), .vars.MODULE_DEPS' "$taskfile")
    fields=("${(@f)metadata}")
    if [[ ${fields[1]} == true ]]; then
        if [[ ${fields[2]} != '!!str' ]]; then
            printf '%s: MODULE_DEPS must be a space-separated string\n' "$taskfile" >&2
            return 1
        fi
        # Read all whitespace-separated words, including YAML multiline strings.
        dependency_words="${(j: :)fields[3,-1]}"
        dependencies=( ${=dependency_words} )
    fi

    visiting[$module]=1
    stack+=("$module")
    for dependency in "${dependencies[@]}"; do
        visit "$dependency"
    done
    stack[-1]=()
    unset "visiting[$module]"
    resolved[$module]=$source
    sources+=("$source")
}

stage_file() {
    local file=$1 filename=${1##*/}
    if [[ -e $stage_dir/$filename ]]; then
        printf 'Duplicate staged filename: %s\n' "$filename" >&2
        return 1
    fi
    cp -- "$file" "$stage_dir/"
}

target=$1
visit "$target"
target_source=${resolved[$target]}
testbench="${target_source%/*}/tb_${target_source##*/}"

if [[ -n $stage_dir ]]; then
    if [[ $mode == --stage-package ]]; then
        for source in "${sources[@]}" "$testbench"; do
            stage_file "$root/$source"
        done
    fi
    for source in "${sources[@]}"; do
        for memory_file in "$root/${source%/*}"/*.mem(N); do
            if [[ ! -f $memory_file ]]; then
                continue
            fi
            stage_file "$memory_file"
        done
    done
    exit 0
fi
if [[ $mode == --testbench ]]; then
    sources+=("$testbench")
fi
printf '%s\n' "${(j: :)sources}"
