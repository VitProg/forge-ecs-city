import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  clearScreen: false,
  server: {
    watch: {
      ignored: ['**/.profiles/**', '**/dist/**', '**/dist-primary/**', '**/dist-pages/**'],
    },
  },
});
