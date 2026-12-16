import { defineConfig, loadEnv } from 'vite';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  return {
    server: {
      proxy: {
        '/api': {
          target: env.NAVUI_API_TARGET || 'http://10.10.0.75:8080',
          changeOrigin: true,
        },
        '/cam': {
          target: env.NAVUI_CAMERA_TARGET || 'http://127.0.0.1:1984',
          changeOrigin: true,
          ws: true,
          rewrite: (path) => path.replace(/^\/cam/, ''),
        },
      },
    },
    build: {
      outDir: 'dist',
      emptyOutDir: true,
      sourcemap: true,
    },
  };
});
