import { defineConfig } from 'vite';

// Bundles the pay-report Edge Function and its shared code into one file,
// dist/pay-report.js, so it can be pasted into the Supabase dashboard's
// function editor without installing anything (README step 5).
export default defineConfig({
  publicDir: false,
  build: {
    outDir: 'dist',
    emptyOutDir: false,
    target: 'esnext',
    minify: false,
    lib: {
      entry: 'supabase/functions/pay-report/index.ts',
      formats: ['es'],
      fileName: () => 'pay-report.js'
    },
    rolldownOptions: {
      external: [/^npm:/, /^jsr:/]
    }
  }
});
