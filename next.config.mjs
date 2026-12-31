/** @type {import('next').NextConfig} */
const nextConfig = {
  // XLSX has optional Node-only streaming/S3 readers. Load it natively on the
  // server rather than bundling those unused optional integrations.
  serverExternalPackages: ['exceljs-community'],
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'ik.imagekit.io',
        port: '',
        pathname: '/**',
      },
    ],
  },
};

export default nextConfig;
