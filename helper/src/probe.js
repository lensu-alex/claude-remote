// Run by the watchdog in a process of its own: can the database be reached from a fresh start?

import { connect, loadConfig } from './config.js';

const config = loadConfig();
const { data, error } = await connect(config).from('devices').select('active').eq('id', config.deviceId).maybeSingle();
if (error) process.exit(1);
process.stdout.write(data?.active === false ? 'inactive' : 'active', () => process.exit(0));
