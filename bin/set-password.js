// Creates a new random panel password, saves its hash and prints it once.
import { setPassword } from '../lib/auth.js';
import { randomPassword } from '../lib/util.js';

const password = randomPassword(20);
await setPassword(password);
console.log(password);
