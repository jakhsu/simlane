/** The top rows of an image, 4 bytes (RGBA) a pixel. */
export type TopRows = {
    width: number;
    height: number;
    rows: number;
    data: Uint8Array;
};
export type DevOverlay = "refresh-banner" | "error-screen";
/**
 * Decodes the first rows of a PNG. Reads only what `simctl io screenshot` writes: RGB or
 * RGBA, 8 or 16 bits, not interlaced. Throws on anything else.
 */
export declare function decodePngTop(png: Uint8Array, fraction?: number): TopRows;
/**
 * What React Native drew over the app in development, if anything: the "Refreshing..."
 * banner, or a full-screen error. It reads a full-width band of the overlay's own colour
 * near the top, so a screen of ours with such a band there would also match.
 */
export declare function findDevOverlay(image: TopRows): DevOverlay | undefined;
export declare function devOverlayInPng(png: Uint8Array): DevOverlay | undefined;
export declare function describeDevOverlay(overlay: DevOverlay): "React Native's blue dev banner (\"Refreshing...\") covers the screen" | "The app shows a React Native error screen (redbox)";
