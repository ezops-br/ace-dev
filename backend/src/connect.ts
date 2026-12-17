/*! ACE · https://polyformproject.org/licenses/perimeter/1.0.1/

This daemon includes Zod.
MIT License

Copyright (c) 2025 Colin McDonnell

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/

// Entry point of the downloadable bundle. Source checkouts use daemon.ts.
import { installHerdr } from "./daemon/adapters/install-herdr.js";
import { settings, USAGE } from "./daemon/entrypoints/cli.js";
import { daemonOnHc } from "./daemon/wiring.js";

const computer = settings(process.env);
delete process.env.ACE_TOKEN;
if (!computer) {
  console.error(USAGE);
  process.exitCode = 1;
} else {
  try {
    const core = await installHerdr();
    if (core !== "hc") console.log("Herdr Core for this computer: " + core);
    process.exitCode = await daemonOnHc(computer, core);
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Could not connect the computer.");
    process.exitCode = 1;
  }
}
