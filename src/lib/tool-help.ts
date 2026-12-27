// What each option in the config panels does, shown by the ? beside it.

type ResourceType = 'folder' | 'file';

export const toolHelp = {
  refresh: 'read this folder again to show changes made outside Notework.',
  reconnect: 'ask for access to this resource again, or choose where it went if it moved.',
  github: 'link more repositories, update the token, or disconnect this GitHub connection.',
  rename: (type: ResourceType) => `give this ${type} a new name in its storage. Notework keeps its links and history pointing to it.`,
  convert: 'replace this Google Doc with an ordinary .ntw file that has the same name and text.',
  relocate: (type: ResourceType) => `move this ${type} into another folder: choose the destination with its choose button. Esc cancels.`,
  delete: (type: ResourceType) => type === 'folder'
    ? 'delete this folder and everything inside it from its storage, after you confirm.'
    : 'delete this file from its storage, after you confirm.',
  multiselect: 'pick several items in this folder with select beside each, then relocate or delete them together from config.',
  relocateSelection: 'move every selected item into another folder: choose the destination with its choose button.',
  deleteSelection: 'delete every selected item from its storage, after you confirm.',
  clearSelection: 'unselect everything and keep choosing.',
  endMultiselect: 'stop selecting and return to the usual tools.'
};
