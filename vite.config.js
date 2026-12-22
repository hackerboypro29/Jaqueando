import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// GitHub Pages project site: https://hackerboypro29.github.io/Jaqueando/
export default defineConfig({
  plugins: [react()],
  base: '/Jaqueando/',
});
