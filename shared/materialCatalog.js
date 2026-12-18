const MATERIAL_CATALOG = [
  {
    category: 'Flex',
    types: ['Normal Flex', 'Black Back Flex', 'Matte Flex'],
  },
  {
    category: 'Canvas',
    types: ['Canvas'],
  },
  {
    category: 'Vinyl',
    types: [
      'Solvent Vinyl',
      'Eco Vinyl',
      'Solvent Vinyl with Sunboard',
      'Eco Vinyl with Sunboard',
    ],
  },
  {
    category: 'Paper Printing',
    types: ['Paper Printing'],
  },
  {
    category: 'MDF',
    types: ['MDF'],
  },
  {
    category: 'Plotter',
    types: ['White Plotter', 'Black Plotter'],
  },
  {
    category: 'Fabric',
    types: ['Fabric', 'Backlit Fabric', 'Blockout Fabric', 'Satin Fabric'],
  },
];

const MATERIAL_TYPO_ALIASES = [
  ['fabrics', 'Fabric', 'Fabric'],
  ['fabricc', 'Fabric', 'Fabric'],
  ['febrics', 'Fabric', 'Fabric'],
  ['febric', 'Fabric', 'Fabric'],
  ['black back lfex', 'Black Back Flex', 'Flex'],
  ['blackback lfex', 'Black Back Flex', 'Flex'],
  ['blackback flex', 'Black Back Flex', 'Flex'],
  ['blackbackflex', 'Black Back Flex', 'Flex'],
  ['blackback', 'Black Back Flex', 'Flex'],
  ['black back', 'Black Back Flex', 'Flex'],
  ['normal lfex', 'Normal Flex', 'Flex'],
  ['normalflex', 'Normal Flex', 'Flex'],
  ['matte lfex', 'Matte Flex', 'Flex'],
  ['matteflex', 'Matte Flex', 'Flex'],
  ['matte fler', 'Matte Flex', 'Flex'],
  ['backlit lfex', 'Backlit Flex', 'Flex'],
  ['backlitflex', 'Backlit Flex', 'Flex'],
  ['frontlit lfex', 'Frontlit Flex', 'Flex'],
  ['frontlitflex', 'Frontlit Flex', 'Flex'],
  ['star lfex', 'Star Flex', 'Flex'],
  ['lfex', 'Flex', 'Flex'],
  ['black back fex', 'Black Back Flex', 'Flex'],
  ['normal fex', 'Normal Flex', 'Flex'],
  ['matte fex', 'Matte Flex', 'Flex'],
  ['fex', 'Flex', 'Flex'],
  ['fler', 'Flex', 'Flex'],
  ['solventvinyl', 'Solvent Vinyl', 'Vinyl'],
  ['ecovinyl', 'Eco Vinyl', 'Vinyl'],
  ['solvent vinyl with sunboard', 'Solvent Vinyl with Sunboard', 'Vinyl'],
  ['solvent vinyl sunboard', 'Solvent Vinyl with Sunboard', 'Vinyl'],
  ['eco vinyl with sunboard', 'Eco Vinyl with Sunboard', 'Vinyl'],
  ['eco vinyl sunboard', 'Eco Vinyl with Sunboard', 'Vinyl'],
  ['vinyl sunboard', 'Solvent Vinyl with Sunboard', 'Vinyl'],
  ['whiteplotter', 'White Plotter', 'Plotter'],
  ['blackplotter', 'Black Plotter', 'Plotter'],
  ['foamboard', 'Foam Board', 'Foam Board'],
  ['paperprinting', 'Paper Printing', 'Paper Printing'],
  ['vinyal', 'Vinyl', 'Vinyl'],
  ['vinyle', 'Vinyl', 'Vinyl'],
  ['vynil', 'Vinyl', 'Vinyl'],
  ['sunbord', 'Sunboard', 'Sunboard'],
  ['sunbaord', 'Sunboard', 'Sunboard'],
  ['canvs', 'Canvas', 'Canvas'],
  ['ploter', 'Plotter', 'Plotter'],
];

// Flat list sorted longest-first for unambiguous phrase matching
const ALL_MATERIAL_TYPES = Array.from(
  new Set([
    ...MATERIAL_CATALOG.flatMap((g) => g.types),
    ...MATERIAL_CATALOG.map((g) => g.category),
    ...MATERIAL_TYPO_ALIASES.map(([alias]) => alias),
    'Backlit Flex',
    'Frontlit Flex',
    'Star Flex',
    'Sunboard',
    'Foam Board',
    'Backlit',
    'One Way Vision',
    'Acrylic',
    'Sticker',
  ])
).sort((a, b) => b.length - a.length);

const TYPE_TO_CATEGORY = new Map();
for (const group of MATERIAL_CATALOG) {
  TYPE_TO_CATEGORY.set(group.category.toLowerCase(), group.category);
  for (const t of group.types) {
    TYPE_TO_CATEGORY.set(t.toLowerCase(), group.category);
  }
}
TYPE_TO_CATEGORY.set('backlit flex', 'Flex');
TYPE_TO_CATEGORY.set('frontlit flex', 'Flex');
TYPE_TO_CATEGORY.set('star flex', 'Flex');
for (const [alias, , category] of MATERIAL_TYPO_ALIASES) {
  TYPE_TO_CATEGORY.set(alias.toLowerCase(), category);
}

const CANONICAL_TYPE_NAME = new Map(
  MATERIAL_TYPO_ALIASES.map(([alias, canonical]) => [alias.toLowerCase(), canonical])
);
for (const t of ALL_MATERIAL_TYPES) {
  if (!CANONICAL_TYPE_NAME.has(t.toLowerCase())) {
    CANONICAL_TYPE_NAME.set(t.toLowerCase(), t);
  }
}

function getCanonicalMaterialType(name) {
  const key = String(name || '').trim().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').toLowerCase();
  return CANONICAL_TYPE_NAME.get(key) || String(name || '').trim();
}

function getParentMaterial(typeName) {
  const canonical = getCanonicalMaterialType(typeName);
  const key = canonical.toLowerCase();
  return TYPE_TO_CATEGORY.get(key) || canonical;
}

module.exports = {
  MATERIAL_CATALOG,
  MATERIAL_TYPO_ALIASES,
  ALL_MATERIAL_TYPES,
  getCanonicalMaterialType,
  getParentMaterial,
};
