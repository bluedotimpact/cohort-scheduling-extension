#!/usr/bin/env node
/* eslint-env node */

const { readdir } = require('node:fs/promises');
const { resolve } = require('node:path');
const { spawn } = require('node:child_process');

const main = async () => {
  const remotes = await getRemotes();

  console.log(`Found ${remotes.length} remotes: ${remotes.join(', ')}\n`)

  // Set the API key
  if (!process.env.AIRTABLE_PERSONAL_ACCESS_TOKEN) {
    throw new Error("Missing environment variable AIRTABLE_PERSONAL_ACCESS_TOKEN")
  }
  await runBlock(['set-api-key', process.env.AIRTABLE_PERSONAL_ACCESS_TOKEN])

  // Intentionally async in loop, if we try to do this in parallel
  // the .tmp folder has clashes
  const failedRemotes = []
  for (const remote of remotes) {
    console.log(`Deploying remote ${remotes.indexOf(remote) + 1}/${remotes.length}: ${remote}`)

    try {
      await runBlock(['release', '--remote', remote])
    } catch (error) {
      console.error(error.message)
      failedRemotes.push(remote)
    }
  }

  if (failedRemotes.length > 0) {
    throw new Error(`Failed to deploy ${failedRemotes.length}/${remotes.length} remotes: ${failedRemotes.join(', ')}`)
  }
}

// `block` exits non-zero on failure (e.g. an unsupported CLI version), so check the code rather than just waiting for exit
const runBlock = (args) => new Promise((resolve, reject) => {
  const child = spawn('block', args, { stdio: 'inherit' })
  child.on('error', reject)
  child.on('exit', (code) => {
    if (code === 0) {
      resolve()
    } else {
      reject(new Error(`block ${args[0]} exited with code ${code}`))
    }
  })
})

const getRemotes = async () => {
  const filenames = await readdir(resolve(__dirname, ".block"))
  const remoteName = filenames.map(filename => {
    if (!filename.endsWith(".remote.json")) {
      throw new Error("Unrecognized .block file: " + filename)
    }
    return filename.slice(0, filename.length - ".remote.json".length)
  })

  return remoteName;
}

main();
