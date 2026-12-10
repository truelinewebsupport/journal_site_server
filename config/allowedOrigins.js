// Frontend origins allowed to call the API (CORS) and to receive users after Google sign-in.
const allowedOrigins = [
  'http://localhost:3000',
  'http://localhost:5000',
  'https://jaieid.com',
  'https://www.jaieid.com',
  'https://aurorajournal.netlify.app',
  'https://jaeid.com',
  'https://www.jaeid.com',
];

const isAllowedOrigin = (url) => {
  if (!url) return false;
  try {
    const { origin } = new URL(url);
    const extra = process.env.FRONTEND_URL ? new URL(process.env.FRONTEND_URL).origin : null;
    return allowedOrigins.includes(origin) || origin === extra;
  } catch {
    return false;
  }
};

module.exports = { allowedOrigins, isAllowedOrigin };
