import { defineConfig } from 'tsup'

// Published entries built as ESM + .d.ts. Peers stay external so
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
    'idempotency/index': 'src/idempotency/index.ts',
    'rate-limit/index': 'src/rate-limit/index.ts',
    'testing/index': 'src/testing/index.ts',
    'capabilities/index': 'src/capabilities/index.ts',
    'admin/index': 'src/admin/index.ts'
  },
  format: ['esm'],
  dts: true,
  tsconfig: 'tsconfig.build.json',
  outDir: 'dist',
  outExtension: () => ({ js: '.mjs' }),
  // The package's own `./capabilities` stays an import, so `CapabilitiesService` is one class and
  // so one injection token, whichever entry a consumer imports it from.
  external: [
    '@bymax-one/nest-core/capabilities',
    /^@nestjs\//,
    'rxjs',
    'reflect-metadata',
    '@prometheus-io/client',
    'helmet'
  ],
  target: 'node26',
  clean: false,
  splitting: false,
  treeshake: true,
  minify: false,
  sourcemap: false
})
