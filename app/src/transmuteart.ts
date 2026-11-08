// The transmuted art's folder on Arweave (116I), fixed when the site is built: empty until
// the transmuted set is uploaded (deploy/nft/upload-nfts.mjs).
import file from "../../deploy/nft/transmuted-art-uri.txt?raw";

export const TRANSMUTED_ART = file.trim();
