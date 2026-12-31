import { emulatorFromDiscovery, parseDiscovery } from "../../../src/device/emulator";

describe("an emulator's discovery file", (): void => {
    const file: string = [
        "emulator.build=14788078",
        "avd.id=ibgamer-game",
        "port.serial=5556",
        "port.adb=5557",
        "avd.name=ibgamer-game",
        'cmdline="qemu-system-aarch64" "-avd" "ibgamer-game"',
        "grpc.token=c2VjcmV0=",
        "grpc.port=56458",
        "",
    ].join("\n");

    it("names its serial, its gRPC port and token, and its AVD", (): void => {
        expect(emulatorFromDiscovery(parseDiscovery(file), 4321)).toEqual({
            pid: 4321,
            serial: "emulator-5556",
            grpcPort: 56458,
            token: "c2VjcmV0=",
            avd: "ibgamer-game",
            owned: false,
        });
    });

    it("is no emulator to drive when it serves no gRPC behind a token", (): void => {
        expect(emulatorFromDiscovery(parseDiscovery(file.replace(/grpc\.token=.*\n/, "")), 1)).toBeUndefined();
        expect(emulatorFromDiscovery(parseDiscovery(file.replace(/grpc\.port=.*\n/, "")), 1)).toBeUndefined();
    });
});
