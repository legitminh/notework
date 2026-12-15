// What each navigation tool does, shown by the ? beside it.

type ResourceType = 'folder' | 'file';

export const toolHelp = {
  search: 'find files by name, text inside files, or tags. Cmd/Ctrl+P finds names and Cmd/Ctrl+F finds text in this folder; add Shift to search everything at home.',
  assistant: 'ask the built-in assistant about your notes. it finds relevant passages, shows their sources, and sends them with your question to the model chosen in app settings → model connections.',
  settings: 'settings for the whole app: linked resources, appearance, keyboard, the editors, saving, export, model connections, and agent access.',
  create: 'create a text file, markdown file, SVG drawing, page folder, visual document, or folder here, or link this folder to another resource.',
  configure: (type: ResourceType) => type === 'folder'
    ? 'tools for this folder: refresh it, rename, relocate, or delete it, and select several of its items at once.'
    : 'tools for this file: rename, relocate, or delete it.',
  refresh: 'read this folder again to show changes made outside Notework.',
  reconnect: 'ask for access to this resource again, or choose where it went if it moved.',
  github: 'link more repositories, update the token, or disconnect this GitHub connection.',
  rename: (type: ResourceType) => `give this ${type} a new name in its storage. Notework keeps its links and history pointing to it.`,
  relocate: (type: ResourceType) => `move this ${type} into another folder: choose the destination with its choose button. Esc cancels.`,
  delete: (type: ResourceType) => type === 'folder'
    ? 'delete this folder and everything inside it from its storage, after you confirm.'
    : 'delete this file from its storage, after you confirm.',
  multiselect: 'pick several items in this folder with select beside each, then relocate or delete them together from config.',
  selection: 'act on the selected items together: relocate or delete them, clear the selection, or end multiselect.',
  relocateSelection: 'move every selected item into another folder: choose the destination with its choose button.',
  deleteSelection: 'delete every selected item from its storage, after you confirm.',
  clearSelection: 'unselect everything and keep choosing.',
  endMultiselect: 'stop selecting and return to the usual tools.',
  guide: 'a short tour of the files Notework starts with and of app settings. follow each step yourself, or let the guide show you.'
};
