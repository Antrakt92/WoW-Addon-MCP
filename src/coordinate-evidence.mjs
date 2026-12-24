const reviewedBuilds = [
  { channel: 'retail', clientVersion: '12.1.7.71240', commit: 'b742986394310dcfa430a38362b9a36bd3b30d4e' },
  { channel: 'retail', clientVersion: '12.1.7.71263', commit: '7e9910727304619bf239e9ef67f8099200880a78' },
  { channel: 'retail', clientVersion: '12.1.7.71319', commit: '440c243e015489ff216f2f57a92530ee10643c2d' },
  { channel: 'retail', clientVersion: '12.1.7.71368', commit: 'c6528f674dcc25b5fa914bc957059c89ee4e99de' },
  { channel: 'retail', clientVersion: '12.1.7.71401', commit: '80b603e11a77e36327fa890584004bc3eb3a6f6c' },
  { channel: 'retail', clientVersion: '12.1.7.71423', commit: 'ff5f9e75ada8a1114ee161bf83b6ae7dcf80dd32' },
  { channel: 'retail', clientVersion: '12.1.7.71586', commit: '1b7e7107d1f403ecbffa334516e711861f8eb15e' },
  { channel: 'forever', clientVersion: '1.60.1.71139', commit: 'd9c22e32cb240afb82bb2ecefbb78ef935333f59' },
  { channel: 'forever', clientVersion: '1.60.1.71309', commit: 'e52e9b10ac9a55e7e3a7956f407da0872bf8a922' },
  { channel: 'forever', clientVersion: '1.60.1.71346', commit: '733304ddcbc8d5253be566457fd2e95f59985d76' },
  { channel: 'forever', clientVersion: '1.60.1.71427', commit: '28a0b3411eda620d36866662e04400b8d27cdd2f' },
  { channel: 'forever', clientVersion: '1.60.1.71542', commit: 'd3c9f5a2632e742b0314bd01ac547abf30d4b8f5' },
  { channel: 'forever', clientVersion: '1.60.1.71619', commit: '2b3f09328bec9bc7ccc08aa3a15090d0307d86ac' },
];

const boundsSource = {
  file: 'Interface/AddOns/Blizzard_PlayerSpells/SpellBook/Blizzard_SpellBookFrameTutorials.lua',
  lines: 'L58-L74',
};

const methods = new Map([
  ['ScriptRegion:GetLeft', {
    field: 'left',
    detail: 'The left edge is an X coordinate in the queried region’s UI units. FrameXML converts it to the destination region’s units by multiplying by the queried region’s effective scale and dividing by the destination region’s effective scale.',
    source: boundsSource,
  }],
  ['ScriptRegion:GetTop', {
    field: 'top',
    detail: 'The top edge is a Y coordinate in the queried region’s UI units. FrameXML converts it to the destination region’s units by multiplying by the queried region’s effective scale and dividing by the destination region’s effective scale.',
    source: boundsSource,
  }],
  ['ScriptRegionResizing:SetPoint', {
    field: 'offsetX, offsetY',
    detail: 'FrameXML rounds both offsets using the anchored region’s effective scale. To derive an offset from two matching anchor coordinates, first convert both coordinates into the anchored region’s UI units, then subtract the relative anchor coordinate from the desired anchor coordinate.',
    source: { file: 'Interface/AddOns/Blizzard_SharedXML/PixelUtil.lua', lines: 'L55-L59' },
  }],
]);

export function coordinateEvidence(entry, info) {
  if (entry.kind !== 'method') return undefined;
  const method = methods.get(entry.fullName);
  if (!method) return undefined;
  const reviewed = reviewedBuilds.some(({ channel, clientVersion, commit }) => (
    channel === info.channel && clientVersion === info.clientVersion && commit === info.commit
  ));
  if (!reviewed) {
    return { status: 'unverified', field: method.field };
  }
  return {
    status: 'framexml_usage',
    field: method.field,
    detail: method.detail,
    sourceUrl: `https://github.com/Gethe/wow-ui-source/blob/${info.commit}/${method.source.file}#${method.source.lines}`,
  };
}
