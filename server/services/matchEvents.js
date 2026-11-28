const subscribers = new Set();

export function subscribeToMatchUpdates(response) {
  subscribers.add(response);
  const heartbeat = setInterval(() => {
    if (!response.destroyed && !response.writableEnded) response.write(': keep-alive\n\n');
  }, 25_000);
  heartbeat.unref();

  const unsubscribe = () => {
    clearInterval(heartbeat);
    subscribers.delete(response);
  };
  response.once('close', unsubscribe);
  return unsubscribe;
}

export function publishMatchUpdates() {
  for (const response of subscribers) {
    if (!response.destroyed && !response.writableEnded) {
      response.write('event: matches-updated\ndata: {}\n\n');
    }
  }
}
