'use strict';

require('dotenv').config();

const createApp  = require('./src/app');
const { PORT }   = require('./src/config/env');

const app = createApp();

// Local only: the Rust web app proxies /api/* over loopback, the port must
// never be reachable from the internet.
app.listen(PORT, '127.0.0.1', () => {
  console.log(`Listening on 127.0.0.1:${PORT}`);
});
