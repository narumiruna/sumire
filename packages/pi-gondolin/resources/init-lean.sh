# Only the Docker build bundles Lean. Mount it read-only inside the guest.
if [ -f /opt/lean.squashfs ]; then
    modprobe loop
    modprobe squashfs
    mkdir -p /opt/lean
    mount -t squashfs -o loop,ro,nodev,nosuid /opt/lean.squashfs /opt/lean
    # Lean's default thread stack reservation exceeds the 512 MiB VM's memory.
    export LEAN_STACK_SIZE_KB=32768
fi
