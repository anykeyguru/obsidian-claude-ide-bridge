'use strict';

// Prism language of a file, by its full name first (Dockerfile, uv.lock,
// .gitignore), then by extension. 'none' shows plain text.
const BY_NAME = {
  dockerfile: 'docker', containerfile: 'docker',
  makefile: 'makefile', gnumakefile: 'makefile',
  'uv.lock': 'toml', 'poetry.lock': 'toml', 'pdm.lock': 'toml', 'cargo.lock': 'toml', pipfile: 'toml',
  'pipfile.lock': 'json',
  '.gitignore': 'ignore', '.dockerignore': 'ignore', '.npmignore': 'ignore', '.prettierignore': 'ignore', '.stignore': 'ignore',
  '.editorconfig': 'ini', '.flake8': 'ini', '.pylintrc': 'ini', '.coveragerc': 'ini',
};

const BY_EXTENSION = {
  py: 'python', pyi: 'python',
  sh: 'bash', bash: 'bash', zsh: 'bash',
  mk: 'makefile',
  sql: 'sql',
  xml: 'markup',
  ini: 'ini', cfg: 'ini', conf: 'ini',
  tf: 'hcl', hcl: 'hcl',
  json: 'json', jsonc: 'json',
  yaml: 'yaml', yml: 'yaml',
  toml: 'toml',
  md: 'markdown',
};

function langOf(name, extension) {
  const lower = name.toLowerCase();
  if (BY_NAME[lower]) return BY_NAME[lower];
  if (lower === '.env' || lower.startsWith('.env.')) return 'bash';
  return BY_EXTENSION[(extension || '').toLowerCase()] || 'none';
}

module.exports = { langOf };
