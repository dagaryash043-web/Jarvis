// What goes into the Windows installer. Jarvis itself is copied as plain files,
// so its workers, model engine and page files load the same way as from source.
const vendor = 'node_modules/node-llama-cpp/llama/';

export default {
  appId: 'com.jarvis.desktop',
  productName: 'Jarvis',
  directories: { output: 'installer/output', buildResources: 'installer' },
  electronDist: 'node_modules/electron/dist',
  asar: false,
  // The project's own packages must stay as they are.
  npmRebuild: false,
  publish: null,
  toolsets: { winCodeSign: '1.1.0' },
  files: [
    // Only these: chats, models, tests and keys can never slip in.
    'package.json', 'LICENSE', 'THIRD_PARTY.md', '*.cjs', 'public/**', 'server/**',
    // Vulkan runs on AMD, Nvidia and Intel cards. The CUDA files would add 500 MB.
    '!node_modules/@node-llama-cpp/win-x64-cuda*{,/**}', '!node_modules/@node-llama-cpp/win-arm64{,/**}',
    // Only needed to compile the engine, which an installed Jarvis never does.
    '!' + vendor + 'gitRelease.bundle', '!' + vendor + '{addon,cmake,patches,profiles,toolchains,xpack}{,/**}',
    '!node_modules/**/*.{lib,map,d.mts,d.cts}'
  ],
  win: { target: [{ target: 'nsis', arch: ['x64'] }], icon: 'public/icons/icon-512.png', artifactName: 'Jarvis-Setup-${version}.${ext}' },
  nsis: {
    // One click, for this Windows user only, without administrator rights.
    oneClick: true, perMachine: false, deleteAppDataOnUninstall: false,
    createDesktopShortcut: true, createStartMenuShortcut: true, shortcutName: 'Jarvis',
    differentialPackage: false, include: 'installer/installer.nsh'
  }
};
