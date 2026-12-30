const dev = process.env.NODE_ENV === 'development';
const headers = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'same-origin' },
  { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
];
const page = { key: 'Content-Security-Policy', value: "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'" };

export default {
  poweredByHeader: false,
  serverExternalPackages: ['@prisma/client', '@prisma/adapter-pg', 'pg', 'nodemailer'],
  headers: async () => [
    { source: '/:path*', headers },
    ...(dev ? [] : [{ source: '/((?!api/).*)', headers: [page] }]), // files set their own, stricter policy
    { source: '/vendor/:file(.*\\.woff2)', headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000' }] },
  ],
  // Every app address, such as /board/abc, opens the same page.
  rewrites: async () => ({ beforeFiles: [{ source: '/', destination: '/index.html' }], fallback: [{ source: '/((?!api/|_next/|.*\\.).*)', destination: '/index.html' }] }),
};
