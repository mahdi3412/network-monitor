/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  experimental: {
    instrumentationHook: true,
    serverComponentsExternalPackages: ["sqlite3"]
  },
  webpack(config, { isServer }) {
    // Keep Node's built-in DNS module out of Webpack's resolver.
    // It is loaded only by the Node.js server instrumentation at runtime.
    if (isServer) {
      config.externals.push(({ request }, callback) => {
        if (request === "node:dns/promises") {
          return callback(null, "commonjs node:dns/promises");
        }
        callback();
      });
    }
    return config;
  }
};

export default nextConfig;
