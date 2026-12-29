import { buildMappingDbInProcess } from './mapping-db';

const parseArgs = (argv: string[]) => {
  let outPath: string | undefined;
  let aniBridgePath: string | undefined;
  let animeListPath: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--out' && argv[i + 1]) {
      outPath = argv[++i];
    } else if (arg === '--anibridge' && argv[i + 1]) {
      aniBridgePath = argv[++i];
    } else if (arg === '--animelist' && argv[i + 1]) {
      animeListPath = argv[++i];
    }
  }

  if (!outPath) {
    throw new Error('Missing required --out <dbPath> argument');
  }

  return { outPath, aniBridgePath, animeListPath };
};

const { outPath, aniBridgePath, animeListPath } = parseArgs(process.argv.slice(2));
buildMappingDbInProcess({
  dbPath: outPath,
  aniBridgePath,
  animeListPath,
});
