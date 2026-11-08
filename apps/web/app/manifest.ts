import type { MetadataRoute } from 'next';

/** Makes UFE installable on a phone's home screen. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'UFE',
    short_name: 'UFE',
    description: 'Finanzas personales, del hogar y del negocio en un solo libro.',
    lang: 'es-DO',
    // US-069 / FR-139: on the phone, UFE opens where money is captured.
    start_url: '/capturar',
    display: 'standalone',
    background_color: '#F3F4EF',
    theme_color: '#0E1A2B',
    icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }],
    shortcuts: [
      { name: 'Registrar un gasto', short_name: 'Gasto', url: '/capturar' },
      { name: 'Dinero disponible', short_name: 'Disponible', url: '/disponible' },
    ],
  };
}
