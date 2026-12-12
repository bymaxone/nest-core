import { defineConfig } from 'tsup'

// Seven published entries built as ESM + .d.ts. Peers stay external so
// the bundle never inlines a consumer-controlled runtime dependency.
export default defineConfig({
  entry: {
    index: 'src/index.ts',
    'pagination/index': 'src/pagination/index.ts',
    'health/index': 'src/health/index.ts',
    'openapi/index': 'src/openapi/index.ts',
    'metrics/index': 'src/metrics/index.ts',
    'http/index': 'src/http/index.ts',
    'metrics-admin/index': 'src/metrics-admin/index.ts',
    'idempotency/index': 'src/idempotency/index.ts'
  },
  format: ['esm'],
  dts: true,
  tsconfig: 'tsconfig.build.json',
  outDir: 'dist',
  outExtension: () => ({ js: '.mjs' }),
  external: [/^@nestjs\//, 'rxjs', 'reflect-metadata', '@prometheus-io/client', 'helmet'],
  target: 'node26',
  clean: false,
  splitting: false,
  treeshake: true,
  minify: false,
  sourcemap: false
})
