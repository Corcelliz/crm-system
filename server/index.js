'use strict';

const config = require('./config');
const { db } = require('./db/database');
const { seedIfEmpty } = require('./db/seed');
const { createApp } = require('./app');

seedIfEmpty();

const app = createApp();

// ---------------------------------------------------------------------------
// Inicialização
// ---------------------------------------------------------------------------
const server = app.listen(config.PORT, config.HOST, () => {
  const url = `http://${config.HOST === '0.0.0.0' ? 'localhost' : config.HOST}:${config.PORT}`;
  console.log(`\n  CRM System rodando em ${url}\n`);
  console.log('  Administrador  admin@crmsystem.com.br     / Admin@2026');
  console.log('  Colaborador    ana.souza@crmsystem.com.br / Colab@2026\n');
});

function shutdown() {
  server.close(() => {
    try {
      db.close();
    } catch {
      /* já fechado */
    }
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

module.exports = app;
