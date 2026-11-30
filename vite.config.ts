import { defineConfig } from 'vite-plus';

export default defineConfig({
  // Relative asset paths, so the build also works from a sub-folder or file host.
  base: './',
  server: { port: 5173 },
  test: {
    include: ['src/**/*.test.js'],
    environment: 'node',
  },
  lint: {
    ignorePatterns: ['dist/**'],
  },
});
