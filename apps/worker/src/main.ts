process.stdout.write('worker scaffold ready; durable job processing is introduced in M3\n');

const shutdown = (): void => {
  process.exit(0);
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
