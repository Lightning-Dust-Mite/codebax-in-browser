// Stateless control plane (ADR-0002 decision 3): the service worker holds no state and tolerates a cold start on every message.
export default defineBackground(() => {});
