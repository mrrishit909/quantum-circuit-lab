import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "QUANTUM · visual circuit lab",
  description: "A browser quantum circuit lab: Bloch spheres, entanglement, shots, noise and a mock hardware backend, on a Rust/WASM state-vector simulator.",
};
export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#060912" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
