export interface GallerySample {
  id: string;
  title: string;
  modality: "image" | "video";
  /** Flagship model to preselect when the user clicks "Try prompt in studio". */
  suggestedModelId: string;
  prompt: string;
  aspectRatio: string;
  url: string;
  posterUrl?: string;
}

/**
 * Saved public Leap showcase outputs for key-free exploration ($0 spend).
 * Clicking "Try prompt" loads the prompt with a compatible current flagship model.
 */
export const GALLERY_SAMPLES: readonly GallerySample[] = [
  {
    id: "swiss-lake",
    title: "Swiss Alpine Lake",
    modality: "image",
    suggestedModelId: "google/nano-banana-3",
    prompt: "A calm Swiss alpine lake with a wooden boathouse mirroring snow-dusted peaks in morning light",
    aspectRatio: "16:9",
    url: "https://gpdiatw6a9ifgvnx.public.blob.vercel-storage.com/media/drop/recipes-v2/travel-clip-06.still.38f6cd7c.jpg",
  },
  {
    id: "cobalt-lamp",
    title: "Cobalt Studio Desk Lamp",
    modality: "image",
    suggestedModelId: "black-forest-labs/flux-3.1-image",
    prompt: "A cobalt blue desk lamp on a mustard yellow studio background, crisp softbox product photography",
    aspectRatio: "1:1",
    url: "https://gpdiatw6a9ifgvnx.public.blob.vercel-storage.com/media/drop/recipes-v2/product-photo-01.a860a3cc.jpg",
  },
  {
    id: "lisbon-poster",
    title: "Lisbon Vintage Railway Poster",
    modality: "image",
    suggestedModelId: "google/nano-banana-3",
    prompt: "A vintage mid-century railway travel poster of Lisbon with warm terracotta rooftops and tram tracks",
    aspectRatio: "1:1",
    url: "https://gpdiatw6a9ifgvnx.public.blob.vercel-storage.com/media/drop/recipes-v2/travel-poster-01.f85ca715.jpg",
  },
  {
    id: "basalt-lighthouse",
    title: "Basalt Cliff Lighthouse",
    modality: "image",
    suggestedModelId: "black-forest-labs/flux-3.1-image",
    prompt: "A weathered lighthouse on dark basalt cliffs overlooking misty ocean waves at dusk, 35mm film photography",
    aspectRatio: "16:9",
    url: "https://gpdiatw6a9ifgvnx.public.blob.vercel-storage.com/media/compare/lighthouse-flux-1.1-pro.2859b0d1.jpg",
  },
  {
    id: "rainy-flower-shop",
    title: "Rainy Corner Flower Shop",
    modality: "image",
    suggestedModelId: "google/nano-banana-3",
    prompt: "A cozy pixel-art corner flower shop glowing warmly in evening rain with wet street reflections",
    aspectRatio: "16:9",
    url: "https://gpdiatw6a9ifgvnx.public.blob.vercel-storage.com/media/drop/recipes-v2/pixel-art-05.9adc87d8.jpg",
  },
  {
    id: "phone-lighthouse",
    title: "Coastal Lighthouse Lock Screen",
    modality: "image",
    suggestedModelId: "black-forest-labs/flux-3.1-image",
    prompt: "A lighthouse on dark coastal rocks in evening fog with one warm lantern window, vertical composition",
    aspectRatio: "9:16",
    url: "https://gpdiatw6a9ifgvnx.public.blob.vercel-storage.com/media/drop/recipes-v2/phone-wallpaper-02.30b45b6a.jpg",
  },
  {
    id: "sauce-bottle-splash",
    title: "Studio Splash Product Clip",
    modality: "video",
    suggestedModelId: "kling/kling-4.0",
    prompt: "A red glass sauce bottle landing cleanly in clear water with crisp slow-motion studio splash",
    aspectRatio: "1:1",
    url: "https://gpdiatw6a9ifgvnx.public.blob.vercel-storage.com/media/drop/recipes-v2/product-video-01.web.54853f81.mp4",
    posterUrl: "https://gpdiatw6a9ifgvnx.public.blob.vercel-storage.com/media/drop/recipes-v2/product-video-01.still.9da1ae57.jpg",
  },
  {
    id: "chair-turntable",
    title: "Modern Lounge Chair Turn",
    modality: "video",
    suggestedModelId: "kling/kling-4.0",
    prompt: "Smooth 360-degree studio turntable shot of a sculpted walnut and cream bouclé lounge chair",
    aspectRatio: "1:1",
    url: "https://gpdiatw6a9ifgvnx.public.blob.vercel-storage.com/media/drop/model-covers/mc-meshy-6-lounge-chair.web.1ad03561.mp4",
    posterUrl: "https://gpdiatw6a9ifgvnx.public.blob.vercel-storage.com/media/drop/model-covers/mc-meshy-6-lounge-chair.poster.493cedf8.jpg",
  },
] as const;

export const GALLERY_URL_SET = new Set<string>(GALLERY_SAMPLES.map((item) => item.url));
