// Per-environment values: the ONLY settings that differ between deployments; fill them from the deployment
// (see README.md, "Fill config.js"). None is a secret (a Maps key is restricted by HTTP referrer instead).
//   API_URL          the Apps Script web app URL ending in /exec
//   OAUTH_CLIENT_ID  the Google OAuth Web client ID (same value as the script's OAUTH_CLIENT_ID property)
//   MAPS_KEY         optional Google Static Maps key; blank hides the Route map toggle (Open in Maps links still work)
// Leave API_URL empty to run against the built-in mock (mock/mock-api.js) with no backend.
window.WWH = { API_URL: 'https://script.google.com/macros/s/AKfycbwv7FOu2-aWy8w8Vdn0NnTJfG5ySSg5ElzhZsPoMxzUbzA-xhCO28rTPp9gmPIfw7W_/exec', OAUTH_CLIENT_ID: '689469827932-qogjvi8738gops011thmqahr7prd5m3b.apps.googleusercontent.com', MAPS_KEY: 'AIzaSyAhnppp276t36urpjbBEDFtQNlqjZaGz8g' };
