import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTs from 'eslint-config-next/typescript';

const config = [
  ...nextVitals,
  ...nextTs,
  {
    rules: {
      // Navegação completa é intencional (login/logout/401): força o servidor a reler o cookie de sessão.
      '@next/next/no-location-assign-relative-destination': 'off',
    },
  },
  { ignores: ['.next/**', 'dev/**', 'next-env.d.ts', 'node_modules/**'] },
];

export default config;
