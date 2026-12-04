/** Content required for every museum exhibit. Alt text and attribution are mandatory. */
export interface Exhibit {
  id: string;
  title: string;
  year: number;
  story: string;
  image: string;
  alt: string;
  credit: string;
}

export interface MuseumRoom {
  id: string;
  title: string;
  summary: string;
  exhibits: Exhibit[];
}
