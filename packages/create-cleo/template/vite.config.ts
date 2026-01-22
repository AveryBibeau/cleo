import { defineConfig } from "vite";
import { cleo } from "@ordinal/cleo";
import preact from '@preact/preset-vite'

export default defineConfig(() => {
  return {
    plugins: [preact(), cleo()],
  };
});
