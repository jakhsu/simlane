export declare function isInputTaken(notifyutilOutput: string): boolean;
/**
 * `expo run:ios` on a simulator opens Device Hub, which then takes over input. When it was not
 * open before `work`, this ends it again. Only SIGKILL leaves the simulators running: a normal quit
 * shuts down every one, other sessions' too.
 */
export declare function withoutDeviceHub<T>(work: () => T): Promise<T>;
/**
 * Xcode 27's Device Hub takes over touch and keyboard input of every booted simulator, and
 * `serve-sim tap` then fails. Quitting Device Hub shuts down every simulator, other sessions'
 * too, so this repairs only one, the way `serve-sim repair-input` does. That restarts SpringBoard
 * and closes the app. After it, the accessibility snapshot is empty until the next boot.
 */
export declare function restoreInput(udid: string, bundleId: string): Promise<boolean>;
