/**
 * Seeded city-map generation for all 25 cities.
 *
 * Every city has a distinct biome palette and a road archetype, and a
 * deterministic layout (roads, water, parks, plots, props and one signature
 * landmark) is regenerated from `(cityNumber, prestigeCount)`. City 1 stays on
 * the classic onboarding map until the first prestige, then evolves like the
 * rest. The live `game_config` row `city_generation_config` can override the
 * shuffle mode, the City 1 lock, the landmark tap tuning and any city's name,
 * theme, archetype or landmark name without an APK update.
 *
 * This module never imports the game: it only reads plain inputs (`districts`,
 * `world`) and returns plain data, so the renderer and the tests can use it.
 */

import { CITY_MAP_ARCHETYPES } from '../map/archetypes.js';

export const WORLD_SIZE = Object.freeze({ w: 2900, h: 1800 });

/** The Founder's Monolith lawn, kept clear by every generated city. */
export const MONUMENT_SPOT = Object.freeze({ x: 1200, y: 330 });

/** Safe defaults for `game_config.city_generation_config`. */
export const CITY_GENERATION_DEFAULTS = Object.freeze({
  prestigeShuffleMode: 'subtle',
  lockCity1OnPrestige: true,
  landmarkTapCooldownSec: 20,
  landmarkTapBonusMultiplier: 1,
  landmarkTapBaseCoins: 120,
  cityOverrides: Object.freeze({}),
});

export const PRESTIGE_SHUFFLE_MODES = Object.freeze(['none', 'subtle', 'full']);

/** The five spatial archetypes of the world canvas (see `js/map/`). */
export const CITY_ARCHETYPES = CITY_MAP_ARCHETYPES;

export const ARCHETYPE_BY_ID = new Map(CITY_ARCHETYPES.map((archetype) => [archetype.id, archetype]));

/** 25 distinct cities: palette, flavor, landmark and base road archetype. */
export const CITY_BIOMES = Object.freeze([
  {
    id: 'classic-metro',
    name: 'Classic Metro',
    flavor: 'Where every empire begins.',
    perk: 'Open plazas and cheap downtown coffee.',
    ground: ['#11161f', '#151d29'],
    grass: '#2f6b45',
    road: '#1c222c',
    roadLine: 'rgba(244, 185, 66, 0.35)',
    water: '#1d5f78',
    waterDeep: '#0d3a4a',
    foliage: { trunk: '#3b2d21', dark: '#1d3728', mid: '#264734', light: '#315840' },
    roof: 'rgba(255, 255, 255, 0.2)',
    accent: '#f4b942',
    cars: ['#e0574f', '#f5c451', '#6fd8f5', '#9fb0c9', '#62c98a', '#c58bf0'],
    landmark: { key: 'clocktower', name: "Founder's Clocktower", perk: 'The clock pays a coin every tap.' },
    archetype: 'classic-grid',
  },
  {
    id: 'coastal-harbor',
    name: 'Coastal Harbor',
    flavor: 'Gulls, salt air and full nets.',
    perk: 'Harbor auctions lift fish prices.',
    ground: ['#0e1a1f', '#132329'],
    grass: '#2f6b56',
    road: '#1b2630',
    roadLine: 'rgba(150, 226, 240, 0.4)',
    water: '#1f7f96',
    waterDeep: '#104857',
    foliage: { trunk: '#40342a', dark: '#1d3a30', mid: '#2a5544', light: '#3a6f58' },
    roof: 'rgba(214, 244, 246, 0.26)',
    accent: '#5cc8d8',
    cars: ['#4fa9bd', '#e9e2d2', '#8bc7b8', '#f0c07a', '#7fa1c4', '#d8eef2'],
    landmark: { key: 'lighthouse', name: 'Grand Lighthouse & Anchor Pier', perk: 'Ships enter a little earlier.' },
    archetype: 'coastal-split',
  },
  {
    id: 'red-rock-oasis',
    name: 'Red Rock Oasis',
    flavor: 'Sun-baked stone and cool shade.',
    perk: 'Desert caravans tip generously.',
    ground: ['#1d120c', '#271811'],
    grass: '#6b4a2c',
    road: '#33231a',
    roadLine: 'rgba(245, 178, 108, 0.42)',
    water: '#2b7f86',
    waterDeep: '#164a52',
    foliage: { trunk: '#4a3524', dark: '#3a4a23', mid: '#4c602d', light: '#627a3a' },
    roof: 'rgba(255, 206, 150, 0.24)',
    accent: '#e08a4f',
    cars: ['#c26a3c', '#e8b06a', '#a45a44', '#f2d0a0', '#8c6a50', '#d98e58'],
    landmark: { key: 'sun-obelisk', name: 'Sandstone Sun Obelisk', perk: 'The noon sun doubles visitor tips.' },
    archetype: 'diagonal-grand-avenue',
  },
  {
    id: 'alpine-timberland',
    name: 'Alpine Timberland',
    flavor: 'Cold peaks, warm lodges.',
    perk: 'Timber lodges heat the whole block.',
    ground: ['#0f1a16', '#15221c'],
    grass: '#356b4a',
    road: '#222b27',
    roadLine: 'rgba(214, 236, 196, 0.38)',
    water: '#2a6f86',
    waterDeep: '#154451',
    foliage: { trunk: '#3d2f22', dark: '#15362a', mid: '#1e4c39', light: '#2b6146' },
    roof: 'rgba(238, 246, 232, 0.24)',
    accent: '#9ed36a',
    cars: ['#6f8f5a', '#d8e6c4', '#b06a4a', '#e2c48a', '#5f7f7a', '#c8d8b0'],
    landmark: { key: 'timber-lodge', name: 'Timber Lodge & Waterfall', perk: 'Mountain spring water is free.' },
    archetype: 'twin-avenue',
  },
  {
    id: 'neon-tech-hub',
    name: 'Neon Tech Hub',
    flavor: 'Every alley runs on light.',
    perk: 'Holographic ads pay per view.',
    ground: ['#0c0d1c', '#12142a'],
    grass: '#2a4a6b',
    road: '#181a2b',
    roadLine: 'rgba(140, 240, 255, 0.45)',
    water: '#3a2f8f',
    waterDeep: '#1e1758',
    foliage: { trunk: '#2a2438', dark: '#1b2a4a', mid: '#2a3f66', light: '#3d5a8a' },
    roof: 'rgba(170, 220, 255, 0.28)',
    accent: '#6fd8f5',
    cars: ['#6fd8f5', '#d16bf0', '#3a4aa8', '#e8e8f8', '#8f6bf0', '#4fa9bd'],
    landmark: { key: 'data-spire', name: 'Holographic Data Spire', perk: 'Free data for every district.' },
    archetype: 'central-roundabout',
  },
  {
    id: 'autumn-valley',
    name: 'Autumn Valley',
    flavor: 'Harvest lights on every hill.',
    perk: 'Harvest market stalls rent low.',
    ground: ['#1a130c', '#241a11'],
    grass: '#5f4a24',
    road: '#2c241b',
    roadLine: 'rgba(245, 196, 100, 0.4)',
    water: '#2a6b74',
    waterDeep: '#164049',
    foliage: { trunk: '#4a3520', dark: '#4a2f1b', mid: '#6b4422', light: '#8a5a2c' },
    roof: 'rgba(255, 224, 170, 0.26)',
    accent: '#f0a54a',
    cars: ['#b8752f', '#e8c06a', '#8c4a2a', '#d89a58', '#a4743c', '#f2d8a0'],
    landmark: { key: 'harvest-wheel', name: 'Harvest Ferris Wheel', perk: 'Lights keep shops open later.' },
    archetype: 'concentric-rings',
  },
  {
    id: 'volcanic-basalt',
    name: 'Volcanic Basalt',
    flavor: 'Built on the cooled lava flow.',
    perk: 'Geothermal power costs nothing.',
    ground: ['#15100f', '#1e1615'],
    grass: '#4a3a2c',
    road: '#291f1d',
    roadLine: 'rgba(255, 138, 92, 0.45)',
    water: '#8a3f2a',
    waterDeep: '#4a1f14',
    foliage: { trunk: '#2c2320', dark: '#2a2420', mid: '#3a3028', light: '#4a3a30' },
    roof: 'rgba(255, 170, 120, 0.26)',
    accent: '#ff8a5c',
    cars: ['#a8432f', '#e08a4f', '#4a3a34', '#c26a4a', '#8a5a44', '#d8a06a'],
    landmark: { key: 'geothermal-core', name: 'Geothermal Core & Observatory', perk: 'Clean power for the whole city.' },
    archetype: 'diagonal-grand-avenue',
  },
  {
    id: 'arctic-tundra',
    name: 'Arctic Tundra',
    flavor: 'Ice roads and warm windows.',
    perk: 'Cold storage keeps stock fresh.',
    ground: ['#0d1419', '#131d24'],
    grass: '#4a6f78',
    road: '#1e2a30',
    roadLine: 'rgba(226, 244, 255, 0.45)',
    water: '#4a9fbc',
    waterDeep: '#286a86',
    foliage: { trunk: '#3a3a3a', dark: '#22434a', mid: '#2e5a63', light: '#3d7480' },
    roof: 'rgba(240, 250, 255, 0.34)',
    accent: '#cfe8f5',
    cars: ['#9fbcc9', '#e8f2f8', '#6f8f9f', '#c8d8e2', '#7f9fb4', '#b0c8d4'],
    landmark: { key: 'ice-citadel', name: 'Ice Citadel', perk: 'Frozen goods never spoil.' },
    archetype: 'concentric-rings',
  },
  {
    id: 'tropical-archipelago',
    name: 'Tropical Archipelago',
    flavor: 'Island trade, warm water.',
    perk: 'Ferries connect every pier.',
    ground: ['#0d1a17', '#122421'],
    grass: '#2a7a4a',
    road: '#1d2a25',
    roadLine: 'rgba(160, 245, 200, 0.4)',
    water: '#28a0a0',
    waterDeep: '#146060',
    foliage: { trunk: '#3a2c20', dark: '#14502f', mid: '#1d6b3f', light: '#2b8a52' },
    roof: 'rgba(230, 255, 236, 0.24)',
    accent: '#40d8b0',
    cars: ['#3ab08a', '#f2e2a0', '#6fd8f5', '#e07a5a', '#8fd8b0', '#d8f2e8'],
    landmark: { key: 'island-bridge', name: 'Archipelago Suspension Bridge', perk: 'Bridge tolls are always waived.' },
    archetype: 'coastal-split',
  },
  {
    id: 'industrial-foundry',
    name: 'Industrial Foundry',
    flavor: 'Smoke, steel and shift whistles.',
    perk: 'Foundry output runs a little hot.',
    ground: ['#141414', '#1c1c1c'],
    grass: '#4a4a3a',
    road: '#252525',
    roadLine: 'rgba(240, 190, 110, 0.35)',
    water: '#3a5f6b',
    waterDeep: '#1e3a44',
    foliage: { trunk: '#332b24', dark: '#2a3324', mid: '#3a4430', light: '#4a553a' },
    roof: 'rgba(255, 226, 180, 0.22)',
    accent: '#c9a05a',
    cars: ['#8a8a8a', '#e0b06a', '#4a4a4a', '#b57a4a', '#9a9a8a', '#d8c8a8'],
    landmark: { key: 'smokestack', name: 'Foundry Smokestack', perk: 'Machinery is produced 5% faster.' },
    archetype: 'twin-avenue',
  },
  {
    id: 'golden-savanna',
    name: 'Golden Savanna',
    flavor: 'Trade under a wide gold sky.',
    perk: 'Open-air markets draw crowds.',
    ground: ['#1a1409', '#241c0e'],
    grass: '#6b5a24',
    road: '#2b2417',
    roadLine: 'rgba(255, 214, 120, 0.45)',
    water: '#2a7f7a',
    waterDeep: '#154a47',
    foliage: { trunk: '#4a3a1c', dark: '#4a5a20', mid: '#6a6a28', light: '#8a8a38' },
    roof: 'rgba(255, 236, 170, 0.3)',
    accent: '#ffd66e',
    cars: ['#d8a83a', '#f2e0a0', '#b0853a', '#e8c46a', '#8a6a2a', '#f2d89a'],
    landmark: { key: 'savanna-gate', name: 'Savanna Sun Gate', perk: 'Caravan trade pays in gold.' },
    archetype: 'diagonal-grand-avenue',
  },
  {
    id: 'emerald-bayou',
    name: 'Emerald Bayou',
    flavor: 'Slow water, bright lanterns.',
    perk: 'Night fishing lifts the market.',
    ground: ['#0b1611', '#101f18'],
    grass: '#1d5f3a',
    road: '#1a2822',
    roadLine: 'rgba(150, 240, 190, 0.36)',
    water: '#1d6b5a',
    waterDeep: '#0d3a30',
    foliage: { trunk: '#33291f', dark: '#123a28', mid: '#1a4f34', light: '#27683f' },
    roof: 'rgba(210, 255, 224, 0.22)',
    accent: '#62c98a',
    cars: ['#3a8a5a', '#b0d89a', '#4a9f8a', '#e0e8b8', '#2a6b4a', '#8ac8a0'],
    landmark: { key: 'lantern-bridge', name: 'Bayou Lantern Bridge', perk: 'Lanterns keep stalls open at night.' },
    archetype: 'coastal-split',
  },
  {
    id: 'cherry-blossom-ward',
    name: 'Cherry Blossom Ward',
    flavor: 'Petals on every roof.',
    perk: 'Blossom festivals fill hotels.',
    ground: ['#1a1016', '#24161e'],
    grass: '#5a4a5a',
    road: '#2b1f27',
    roadLine: 'rgba(255, 190, 214, 0.42)',
    water: '#3a6b8a',
    waterDeep: '#1e3f57',
    foliage: { trunk: '#3d2c2c', dark: '#5a2a3f', mid: '#8a3f5a', light: '#c26a8a' },
    roof: 'rgba(255, 220, 234, 0.3)',
    accent: '#f2a0c0',
    cars: ['#e89ab4', '#f2e0ea', '#c46a8a', '#b0a0c8', '#8a5a74', '#f2c8d8'],
    landmark: { key: 'torii-temple', name: 'Blossom Torii Temple', perk: 'Festival weekends boost retail.' },
    archetype: 'twin-avenue',
  },
  {
    id: 'solar-mesa',
    name: 'Solar Mesa',
    flavor: 'Glass mirrors chase the sun.',
    perk: 'Solar output peaks at noon.',
    ground: ['#1a0f0c', '#241612'],
    grass: '#6b4a2a',
    road: '#2b1f18',
    roadLine: 'rgba(255, 210, 120, 0.45)',
    water: '#2a6b86',
    waterDeep: '#143a4a',
    foliage: { trunk: '#4a3520', dark: '#5a4a20', mid: '#7a5f28', light: '#9a7a34' },
    roof: 'rgba(255, 236, 190, 0.3)',
    accent: '#ffb347',
    cars: ['#e08a3a', '#f2d8a0', '#b06a2a', '#f0c46a', '#8a5a2a', '#ffd88a'],
    landmark: { key: 'solar-array', name: 'Solar Mesa Observatory', perk: 'Mirror arrays sell power back.' },
    archetype: 'central-roundabout',
  },
  {
    id: 'sunken-canal-city',
    name: 'Sunken Canal City',
    flavor: 'Streets that float on locks.',
    perk: 'Canal barges move goods cheaply.',
    ground: ['#0b1418', '#101d22'],
    grass: '#2a5a5a',
    road: '#18262b',
    roadLine: 'rgba(150, 230, 240, 0.36)',
    water: '#1d6b86',
    waterDeep: '#0d3a4a',
    foliage: { trunk: '#332c24', dark: '#164a40', mid: '#1e5f4f', light: '#2a7560' },
    roof: 'rgba(210, 244, 250, 0.26)',
    accent: '#5cc8d8',
    cars: ['#3a8a9a', '#c8e8ee', '#5fa8b8', '#e0d8c0', '#2a5a6b', '#9ad0da'],
    landmark: { key: 'canal-lock', name: 'Canal Lock Fountain', perk: 'Locks let barges skip the queue.' },
    archetype: 'coastal-split',
  },
  {
    id: 'bioluminescent-cavern',
    name: 'Bioluminescent Cavern',
    flavor: 'Light that grows from stone.',
    perk: 'Cavern tours sell out nightly.',
    ground: ['#0a0f18', '#0e1522'],
    grass: '#1a4a4a',
    road: '#141c28',
    roadLine: 'rgba(130, 250, 230, 0.4)',
    water: '#1a6b7a',
    waterDeep: '#0a3a44',
    foliage: { trunk: '#22262e', dark: '#123a3a', mid: '#1a5050', light: '#286868' },
    roof: 'rgba(150, 255, 236, 0.28)',
    accent: '#62f0d8',
    cars: ['#3ab0a0', '#b0f0e8', '#5a8a9a', '#e0d8f0', '#2a5a66', '#7ad8cc'],
    landmark: { key: 'crystal-cavern', name: 'Glowing Crystal Cavern', perk: 'Glow-moss lamps cost nothing.' },
    archetype: 'concentric-rings',
  },
  {
    id: 'mediterranean-cliffside',
    name: 'Mediterranean Cliffside',
    flavor: 'White walls above blue water.',
    perk: 'Cliff terraces catch the sea breeze.',
    ground: ['#12151a', '#1a1f26'],
    grass: '#4a6b4a',
    road: '#20272d',
    roadLine: 'rgba(240, 244, 220, 0.4)',
    water: '#2a8fa8',
    waterDeep: '#145a6b',
    foliage: { trunk: '#4a3a28', dark: '#1e4a34', mid: '#2a6644', light: '#3a8054' },
    roof: 'rgba(255, 244, 224, 0.3)',
    accent: '#e8dcc0',
    cars: ['#e0d8c0', '#3a7a9a', '#c8b090', '#6fa8c4', '#f2ece0', '#8a6a4a'],
    landmark: { key: 'cliff-villa', name: 'Cliffside Villa & Terrace', perk: 'Sea-view rooms earn a premium.' },
    archetype: 'central-roundabout',
  },
  {
    id: 'steampunk-clockwork',
    name: 'Steampunk Clockwork',
    flavor: 'Every street runs on gears.',
    perk: 'Clockwork shops never close.',
    ground: ['#1a140d', '#241c12'],
    grass: '#5a4a2a',
    road: '#2b211a',
    roadLine: 'rgba(230, 190, 120, 0.4)',
    water: '#4a5f5a',
    waterDeep: '#283a34',
    foliage: { trunk: '#3d2f21', dark: '#3a3324', mid: '#4f4530', light: '#66583c' },
    roof: 'rgba(255, 220, 160, 0.28)',
    accent: '#d8a85a',
    cars: ['#b8853a', '#e0c48a', '#6a5a3a', '#c49a5a', '#8a6a3a', '#f0d8a8'],
    landmark: { key: 'gear-tower', name: 'Clockwork Gear Tower', perk: 'Gears power the street lamps.' },
    archetype: 'twin-avenue',
  },
  {
    id: 'bamboo-highlands',
    name: 'Bamboo Highlands',
    flavor: 'Mist, stairs and green.',
    perk: 'Bamboo scaffolding is free.',
    ground: ['#0d1610', '#122018'],
    grass: '#2a6b3a',
    road: '#1d2820',
    roadLine: 'rgba(180, 236, 160, 0.36)',
    water: '#2a7a74',
    waterDeep: '#154a44',
    foliage: { trunk: '#3a3a24', dark: '#1e5a2a', mid: '#2a7034', light: '#3a8a40' },
    roof: 'rgba(220, 255, 200, 0.26)',
    accent: '#8ad86a',
    cars: ['#5a9a4a', '#c8e8b0', '#8a8a4a', '#e0f0d8', '#3a6a3a', '#a8d08a'],
    landmark: { key: 'bamboo-pagoda', name: 'Bamboo Sky Pagoda', perk: 'Highland tea houses earn extra.' },
    archetype: 'concentric-rings',
  },
  {
    id: 'crystalline-glacier',
    name: 'Crystalline Glacier',
    flavor: 'Ice cut into avenues.',
    perk: 'Prism towers split the light.',
    ground: ['#0c1218', '#111922'],
    grass: '#4a6f86',
    road: '#1a242c',
    roadLine: 'rgba(190, 236, 255, 0.45)',
    water: '#3a8fbc',
    waterDeep: '#1d5a7a',
    foliage: { trunk: '#3a4048', dark: '#22505a', mid: '#2e6876', light: '#3d8092' },
    roof: 'rgba(230, 248, 255, 0.34)',
    accent: '#9fd8f0',
    cars: ['#7fb0c8', '#e8f4fa', '#4a7f9a', '#b0d0e0', '#5f8fa8', '#d0e8f2'],
    landmark: { key: 'prism-spire', name: 'Crystal Prism Spire', perk: 'Refracted light powers signs.' },
    archetype: 'diagonal-grand-avenue',
  },
  {
    id: 'crimson-canyon',
    name: 'Crimson Canyon',
    flavor: 'Red stone, deep shadows.',
    perk: 'Canyon tours sell out at dusk.',
    ground: ['#180c0c', '#221212'],
    grass: '#6b3030',
    road: '#2b1a1a',
    roadLine: 'rgba(255, 170, 150, 0.42)',
    water: '#2a5f7a',
    waterDeep: '#153a4a',
    foliage: { trunk: '#3d2420', dark: '#4a2020', mid: '#6b2a28', light: '#8a3a34' },
    roof: 'rgba(255, 200, 180, 0.28)',
    accent: '#f2685f',
    cars: ['#c24a44', '#f0b0a0', '#8a3a34', '#e07a6a', '#5a2a2a', '#f2d0c8'],
    landmark: { key: 'canyon-arch', name: 'Crimson Canyon Sky Arch', perk: 'Canyon views double photo sales.' },
    archetype: 'diagonal-grand-avenue',
  },
  {
    id: 'floating-sky-docks',
    name: 'Floating Sky-Docks',
    flavor: 'Airship docks above the clouds.',
    perk: 'Skylanes cut delivery times.',
    ground: ['#0d121b', '#131a25'],
    grass: '#3a5a7a',
    road: '#1c2530',
    roadLine: 'rgba(210, 236, 255, 0.42)',
    water: '#4a8fc4',
    waterDeep: '#245a86',
    foliage: { trunk: '#2e3540', dark: '#22485a', mid: '#2e5f78', light: '#3d789a' },
    roof: 'rgba(236, 248, 255, 0.36)',
    accent: '#9fc8f2',
    cars: ['#7fa8d0', '#e8f0fa', '#4a6f9a', '#c8d8f0', '#5a7fa8', '#b0c8e8'],
    landmark: { key: 'sky-dock', name: 'Floating Sky-Dock', perk: 'Airship freight skips tolls.' },
    archetype: 'coastal-split',
  },
  {
    id: 'ancient-sandstone-ruins',
    name: 'Ancient Sandstone Ruins',
    flavor: 'Old walls under older stars.',
    perk: 'Relic digs attract collectors.',
    ground: ['#1a140c', '#241b11'],
    grass: '#6b5a30',
    road: '#2b2218',
    roadLine: 'rgba(240, 210, 150, 0.4)',
    water: '#2a6f74',
    waterDeep: '#153f44',
    foliage: { trunk: '#4a3a24', dark: '#4a4a24', mid: '#66602c', light: '#807838' },
    roof: 'rgba(255, 230, 180, 0.26)',
    accent: '#d8b878',
    cars: ['#b89a5a', '#e8d8a8', '#8a7a4a', '#d0b880', '#6a5a3a', '#f0e0b8'],
    landmark: { key: 'ziggurat', name: 'Ancient Sandstone Ziggurat', perk: 'Relic digs add a small bonus.' },
    archetype: 'diagonal-grand-avenue',
  },
  {
    id: 'orbital-spaceport',
    name: 'Orbital Spaceport',
    flavor: 'Launch windows over the city.',
    perk: 'Orbital cargo clears customs first.',
    ground: ['#080b16', '#0d1120'],
    grass: '#2a3a5a',
    road: '#151b2b',
    roadLine: 'rgba(150, 210, 255, 0.45)',
    water: '#3a4f9a',
    waterDeep: '#1e2a5a',
    foliage: { trunk: '#262c38', dark: '#1a2a4a', mid: '#26395f', light: '#344c78' },
    roof: 'rgba(200, 230, 255, 0.32)',
    accent: '#8fb8ff',
    cars: ['#7f9fd8', '#e0e8fa', '#4a5f9a', '#b0c0e8', '#5a6fa8', '#c8d4f2'],
    landmark: { key: 'launchpad', name: 'Orbital Launchpad', perk: 'Orbital freight queues jump.' },
    archetype: 'concentric-rings',
  },
  {
    id: 'golden-elysium',
    name: 'Golden Elysium',
    flavor: 'The last city, the first empire.',
    perk: 'Golden halls host every gala.',
    ground: ['#16110a', '#1f1810'],
    grass: '#6b5a30',
    road: '#2b2418',
    roadLine: 'rgba(255, 226, 150, 0.5)',
    water: '#3a7f8f',
    waterDeep: '#1e4a57',
    foliage: { trunk: '#4a3a20', dark: '#4a4a24', mid: '#6b6b2c', light: '#8f8f3a' },
    roof: 'rgba(255, 240, 190, 0.38)',
    accent: '#ffd66e',
    cars: ['#e8c05a', '#f8ecb8', '#c09a3a', '#f0d88a', '#9a7a2a', '#ffe9a8'],
    landmark: { key: 'halo-dome', name: 'Elysium Golden Halo Dome', perk: 'Golden halls boost every district.' },
    archetype: 'central-roundabout',
  },
]);

export const BIOME_BY_ID = new Map(CITY_BIOMES.map((biome) => [biome.id, biome]));

/* ------------------------------------------------------- deterministic RNG */

/** Mulberry32: a tiny, fast, deterministic 32-bit PRNG returning [0, 1). */
export function mulberry32(seed) {
  let value = seed >>> 0;
  return function random() {
    value = (value + 0x6d2b79f5) >>> 0;
    let t = value;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clampCity(value) {
  return Math.max(1, Math.min(25, Math.floor(Number(value) || 1)));
}

function clampPrestige(value) {
  return Math.max(0, Math.min(1e6, Math.floor(Number(value) || 0)));
}

/** The seed for one city at one prestige run: stable across reloads. */
export function citySeed(cityNumber, prestigeCount = 0) {
  const city = clampCity(cityNumber);
  const prestige = clampPrestige(prestigeCount);
  return (Math.imul(city, 0x9e3779b1) ^ Math.imul(prestige + 1, 0x85ebca6b)) >>> 0;
}

/* ---------------------------------------------------- config normalization */

function configObject(value) {
  let current = value;
  for (let depth = 0; depth < 2 && typeof current === 'string'; depth += 1) {
    try {
      current = JSON.parse(current);
    } catch {
      return null;
    }
  }
  return current && typeof current === 'object' && !Array.isArray(current) ? current : null;
}

function configNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  if (!text) return undefined;
  const number = Number(text);
  if (Number.isFinite(number)) return number;
  const parsed = Number.parseFloat(text);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function configBoolean(value) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value !== 'string') return undefined;
  const text = value.trim().toLowerCase();
  if (['true', '1', 'yes', 'on', 'enabled'].includes(text)) return true;
  if (['false', '0', 'no', 'off', 'disabled'].includes(text)) return false;
  return undefined;
}

function cleanLabel(value, max) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function normalizeShuffle(value) {
  if (typeof value !== 'string') return undefined;
  const text = value.trim().toLowerCase();
  return PRESTIGE_SHUFFLE_MODES.includes(text) ? text : undefined;
}

/** Keep only `"1"`–`"25"` and the fields this build understands. */
function normalizeCityOverrides(value) {
  const source = configObject(value);
  if (!source) return undefined;
  const overrides = {};
  for (const [rawKey, rawEntry] of Object.entries(source)) {
    const number = Math.floor(Number(rawKey));
    if (!Number.isInteger(number) || number < 1 || number > 25) continue;
    const entry = configObject(rawEntry);
    if (!entry) continue;
    const override = {};
    const name = cleanLabel(entry.name, 40);
    if (name) override.name = name;
    const theme = typeof entry.theme === 'string' ? entry.theme.trim().toLowerCase() : '';
    if (BIOME_BY_ID.has(theme)) override.theme = theme;
    const archetype = typeof entry.archetype === 'string' ? entry.archetype.trim().toLowerCase() : '';
    if (ARCHETYPE_BY_ID.has(archetype)) override.archetype = archetype;
    const landmarkName = cleanLabel(entry.landmarkName ?? entry.landmark_name, 40);
    if (landmarkName) override.landmarkName = landmarkName;
    if (Object.keys(override).length) overrides[number] = override;
  }
  return overrides;
}

/**
 * Keep only the `city_generation_config` fields this build applies. Only
 * present fields are returned, so `applyCityGenerationConfig` can merge them
 * over the defaults rather than resetting the tuning to zero.
 */
export function normalizeCityGenerationConfig(value) {
  const config = {};
  const source = configObject(value);
  if (!source) return config;

  const shuffle = normalizeShuffle(
    source.prestigeShuffleMode ?? source.prestige_shuffle_mode ?? source.shuffle,
  );
  if (shuffle) config.prestigeShuffleMode = shuffle;

  const lock = configBoolean(
    source.lockCity1OnPrestige ?? source.lock_city_1_on_prestige ?? source.lock_city_1,
  );
  if (lock !== undefined) config.lockCity1OnPrestige = lock;

  const cooldown = configNumber(
    source.landmarkTapCooldownSec ?? source.landmark_tap_cooldown_sec,
  );
  if (cooldown !== undefined) {
    config.landmarkTapCooldownSec = Math.min(Math.max(cooldown, 0), 3600);
  }

  const bonus = configNumber(
    source.landmarkTapBonusMultiplier ?? source.landmark_tap_bonus_multiplier,
  );
  if (bonus !== undefined) {
    config.landmarkTapBonusMultiplier = Math.min(Math.max(bonus, 0), 25);
  }

  const base = configNumber(source.landmarkTapBaseCoins ?? source.landmark_tap_base_coins);
  if (base !== undefined && base >= 0) {
    config.landmarkTapBaseCoins = Math.min(Math.floor(base), 100000);
  }

  const overrides = normalizeCityOverrides(source.cityOverrides ?? source.city_overrides);
  if (overrides) config.cityOverrides = overrides;

  return config;
}

/**
 * Merge every `game_config` row into one object. The `city_generation_config`
 * row holds the whole object, while a setting such as
 * `prestige_shuffle_mode` is its own row with a bare value; both apply, and the
 * per-setting row wins because it is the more specific edit.
 */
export function cityGenerationFromRows(rows) {
  const merged = {};
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== 'object' || !row.key) continue;
    Object.assign(merged, normalizeCityGenerationConfig(row.value));
    Object.assign(merged, normalizeCityGenerationConfig({ [row.key]: row.value }));
  }
  return merged;
}

/** The tuning in force: defaults with the last applied `game_config` merge. */
const LIVE = {
  ...CITY_GENERATION_DEFAULTS,
  cityOverrides: {},
};
let liveVersion = 0;

/** Apply a live `game_config` merge; returns the tuning now in force. */
export function applyCityGenerationConfig(value) {
  const config = normalizeCityGenerationConfig(value);
  Object.assign(LIVE, config);
  liveVersion += 1;
  return cityGenerationConfig();
}

export function cityGenerationConfig() {
  return {
    ...LIVE,
    cityOverrides: { ...LIVE.cityOverrides },
  };
}

/* --------------------------------------------------------------- biomes */

/** One city's palette with the live name/theme/archetype overrides applied. */
export function cityBiome(cityNumber, config = cityGenerationConfig()) {
  const city = clampCity(cityNumber);
  const base = CITY_BIOMES[city - 1];
  const settings = normalizeCityGenerationConfig(config);
  const overrides = settings.cityOverrides ?? cityGenerationConfig().cityOverrides;
  const override = overrides[city] ?? {};
  const palette = override.theme ? BIOME_BY_ID.get(override.theme) ?? base : base;
  return {
    key: base.id,
    cityNumber: city,
    theme: palette.id,
    name: override.name || base.name,
    flavor: palette.flavor,
    perk: palette.perk,
    ground: palette.ground,
    grass: palette.grass,
    road: palette.road,
    roadLine: palette.roadLine,
    water: palette.water,
    waterDeep: palette.waterDeep,
    foliage: palette.foliage,
    roof: palette.roof,
    accent: palette.accent,
    cars: palette.cars,
    landmark: {
      key: palette.landmark.key,
      name: override.landmarkName || base.landmark.name,
      perk: palette.landmark.perk,
    },
    archetype: override.archetype || base.archetype,
  };
}

/** The live display name: `city_overrides` can rename a city remotely. */
export function cityDisplayName(cityNumber, fallback = '') {
  const city = clampCity(cityNumber);
  const override = cityGenerationConfig().cityOverrides?.[city]?.name;
  return override || fallback;
}
