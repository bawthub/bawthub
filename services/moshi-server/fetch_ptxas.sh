#!/usr/bin/env bash
# First-start provisioning for the optional GPU worker. Download, do not install,
# the exact NVIDIA package, and copy only ptxas to the local tool cache.
set -euo pipefail

package=cuda-nvcc-12-8
version=12.8.93-1
cache=${MOSHI_TOOLCHAIN_DIR:-/app/.toolchain}
keyring=/usr/share/keyrings/cuda-archive-keyring.gpg
slot="$cache/$package-$version"

mkdir -p -- "$cache"
exec 9>"$cache/.ptxas.lock"
flock -x 9

if [[ ! -e "$slot" ]]; then
    scratch=$(mktemp -d "$cache/.ptxas.XXXXXXXX")
    trap 'rm -rf -- "$scratch"' EXIT
    mkdir -p "$scratch/lists/partial" "$scratch/result"
    # Use only NVIDIA's signed Ubuntu 22.04 x86_64 repository and its pinned
    # base-image keyring. Keep package lists and downloads out of system APT.
    printf 'deb [arch=amd64 signed-by=%s] https://developer.download.nvidia.com/compute/cuda/repos/ubuntu2204/x86_64/ /\n' "$keyring" > "$scratch/nvidia.list"
    printf '%s\n' \
        'Dir::Etc::main "-";' \
        'Dir::Etc::parts "-";' \
        "Dir::Etc::sourcelist \"$scratch/nvidia.list\";" \
        'Dir::Etc::sourceparts "-";' \
        "Dir::State::lists \"$scratch/lists\";" \
        'Dir::Cache::pkgcache "";' \
        'Dir::Cache::srcpkgcache "";' \
        'APT::Sandbox::User "root";' \
        'Acquire::Retries "2";' \
        'Acquire::https::Timeout "60";' > "$scratch/apt.conf"
    export APT_CONFIG="$scratch/apt.conf"
    printf 'Moshi: fetching %s=%s from NVIDIA (local use only)\n' "$package" "$version" >&2
    (
        cd -- "$scratch"
        apt-get update --error-on=any
        apt-get download "$package=$version"
    ) >&2
    dpkg-deb --fsys-tarfile "$scratch/${package}_${version}_amd64.deb" \
        | tar -xOf - ./usr/local/cuda-12.8/bin/ptxas > "$scratch/result/ptxas"
    chmod 0755 "$scratch/result/ptxas"
    "$scratch/result/ptxas" --version >&2
    (cd "$scratch/result" && sha256sum ptxas > SHA256SUMS)
    mv -T -- "$scratch/result" "$slot"
fi

if ! (cd "$slot" && [[ ! -L ptxas && -x ptxas ]] && sha256sum --check --strict --status SHA256SUMS); then
    printf 'Moshi: invalid cached CUDA assembler in %s; remove that cache entry and retry\n' "$slot" >&2
    exit 1
fi
printf '%s\n' "$slot/ptxas"
