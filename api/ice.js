// Returns the ICE servers the browser uses to connect devices to each other.
// STUN (free) works when both devices are on the same Wi-Fi or on friendly networks.
// For phone-on-mobile-data <-> laptop-on-Wi-Fi, add a TURN relay via environment
// variables in Vercel (Project -> Settings -> Environment Variables):
//   TURN_URLS        comma-separated, e.g. turn:global.relay.metered.ca:80,turns:global.relay.metered.ca:443?transport=tcp
//   TURN_USERNAME
//   TURN_CREDENTIAL
module.exports = (req, res) => {
  const iceServers = [
    { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }
  ];
  const { TURN_URLS, TURN_USERNAME, TURN_CREDENTIAL } = process.env;
  if (TURN_URLS && TURN_USERNAME && TURN_CREDENTIAL) {
    iceServers.push({
      urls: TURN_URLS.split(',').map(s => s.trim()).filter(Boolean),
      username: TURN_USERNAME,
      credential: TURN_CREDENTIAL
    });
  }
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({ iceServers, turn: iceServers.length > 1 });
};
