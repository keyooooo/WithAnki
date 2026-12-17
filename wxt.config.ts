import preact from '@preact/preset-vite';
import { defineConfig } from 'wxt';

export default defineConfig({
  srcDir: 'src',
  publicDir: 'public',
  outDir: '.output',
  vite: () => ({
    plugins: [preact({ reactAliasesEnabled: false })],
    build: {
      sourcemap: false,
      minify: true,
    },
  }),
  manifest: {
    name: 'WithAnki',
    description:
      'Lightweight LLM-assisted English sentence mining, Chinese-to-Native-English conversion, and Anki card generator.',
    permissions: ['sidePanel', 'contextMenus', 'storage', 'activeTab'],
    host_permissions: ['http://127.0.0.1/*', 'http://localhost/*'],
    optional_host_permissions: ['https://*/*'],
    web_accessible_resources: [
      {
        resources: ['sidepanel.html'],
        matches: ['http://*/*', 'https://*/*'],
        use_dynamic_url: true,
      },
    ],
    action: {
      default_title: 'WithAnki',
    },
    commands: {
      'open-withanki': {
        suggested_key: {
          default: 'Alt+A',
        },
        description: 'Open WithAnki side panel for selected text',
      },
    },
    icons: {
      16: 'icon/16.png',
      32: 'icon/32.png',
      48: 'icon/48.png',
      128: 'icon/128.png',
    },
  },
});
