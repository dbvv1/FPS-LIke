export const RELAY_PILOT_ID = 'relay-service-v1';
export function relayPilotEnabled(search: string) {
  const p = new URLSearchParams(search);
  const exact = (key: string, value: string) => p.getAll(key).length === 1 && p.get(key) === value;
  return exact('relayPilot', RELAY_PILOT_ID) && exact('gameplay', 'offline-training-v1')
    && exact('environment', 'courtyard-v1') && exact('dressing', 'courtyard-dressing-v1');
}
