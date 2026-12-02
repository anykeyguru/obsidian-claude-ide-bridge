'use strict';

const { PluginSettingTab, Setting } = require('obsidian');
const { FORMATS } = require('./formats');
const { SECRET_DIRS, SECRET_FILES, SAFE_ENV_SUFFIXES } = require('./hidden');

const MODE_LABELS = { preview: 'Viewer', source: 'Editor', both: 'Both' };
const FORMAT_NAMES = {
  html: 'HTML', json: 'JSON', yaml: 'YAML', toml: 'TOML', jsonl: 'JSONL', csv: 'CSV and TSV',
  mermaid: 'Mermaid', puml: 'PlantUML', 'plain-text': 'Code and text',
};

const extensionsOf = (format) => format.extensions
  .map((e) => (e ? `.${e}` : 'no extension'))
  .join(', ');

class BridgeSettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    const { containerEl: el, plugin } = this;
    el.empty();

    new Setting(el).setName('Connection').setHeading();
    const sessions = plugin.clients ? plugin.clients.size : 0;
    new Setting(el)
      .setName('Claude Code')
      .setDesc(sessions
        ? `${sessions} session${sessions === 1 ? '' : 's'} connected on 127.0.0.1:${plugin.port}.`
        : `Listening on 127.0.0.1:${plugin.port}. Run claude in a terminal and type /ide.`);

    new Setting(el)
      .setName('Default view')
      .setDesc('How a file of each kind opens. The buttons above a file switch it too.')
      .setHeading();
    for (const format of FORMATS.filter((f) => !f.binary && f.mount)) {
      new Setting(el)
        .setName(FORMAT_NAMES[format.id] || format.id)
        .setDesc(extensionsOf(format))
        .addDropdown((dropdown) => {
          for (const [mode, label] of Object.entries(MODE_LABELS)) dropdown.addOption(mode, label);
          dropdown.setValue(plugin.settings.modes[format.id] || 'preview');
          dropdown.onChange(async (mode) => {
            plugin.settings.modes[format.id] = mode;
            await plugin.saveData(plugin.settings);
            plugin.refreshModes(format.id);
          });
        });
    }

    new Setting(el).setName('Extensions owned by other plugins').setHeading();
    const taken = plugin.takenExtensions || [];
    new Setting(el).setDesc(taken.length
      ? `Another plugin opens ${taken.map((e) => `.${e}`).join(', ')}. Use "Open in Claude IDE Bridge" from the file menu, or turn that plugin off and reload.`
      : 'None: every supported file type opens here.');

    new Setting(el).setName('Hidden files').setHeading();
    new Setting(el).setDesc(
      'The command "Open hidden file" never lists files that usually hold credentials, so their text cannot reach Claude: '
      + `.env and .env.* (except ${SAFE_ENV_SUFFIXES.map((s) => `.${s}`).join(', ')}), `
      + `${[...SECRET_FILES].join(', ')} and the folders ${[...SECRET_DIRS].join(', ')}. This list is fixed.`,
    );
  }
}

module.exports = { BridgeSettingTab, FORMAT_NAMES };
