import { buildApp } from './app';

async function main() {
  const app = await buildApp();

  const config = app.config;
  try {
    await app.listen({ port: config.port, host: config.host });
    app.log.info(`ELA API listening on http://${config.host}:${config.port}`);
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
}

main();
