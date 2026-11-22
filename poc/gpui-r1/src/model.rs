//! 固定曲库数据（合成，不承载任何生产数据）。
//!
//! 与 B5/B6A 的口径对齐：每个歌单固定曲目数，封面走本地 SVG 资源，
//! 这样渲染压力来自「列表 + 图片 + 文本」本身，而不是磁盘或网络。

#[derive(Clone)]
pub struct Track {
    pub title: String,
    pub album: String,
    pub duration: String,
    pub art: String,
}

#[derive(Clone)]
pub struct Playlist {
    pub name: String,
    pub desc: String,
    pub tracks: Vec<Track>,
}

const TITLES: &[&str] = &[
    "Midnight Reverie",
    "Neon Bloom",
    "Slow Orbit",
    "Glass Harbor",
    "Ember Line",
    "Paper Planes",
    "Velvet Static",
    "Golden Hour",
    "Fading Signal",
    "Crystal Drift",
    "Undertow",
    "Lanterns",
    "Phantom Rider",
    "Soft Collision",
    "Echo Chamber",
    "Northern Lights",
    "Salt & Ash",
    "Hollow Cables",
    "Amber Static",
    "Quiet Machines",
];

const ALBUMS: &[&str] = &[
    "Nocturnes",
    "Prism",
    "Coastal",
    "Afterglow",
    "Static Bloom",
    "Meridian",
];

pub fn build_library(list_len: usize, assets_dir: &str, art_ext: &str) -> Vec<Playlist> {
    // 空列表会让 library.rs 第一帧就索引 tracks[0] / 取模 panic。测量脚本
    // （r1-measure.js）已在参数层挡住 list<1，这里做应用侧纵深防御，给出
    // 能看懂的错误而不是栈回溯。
    assert!(list_len > 0, "R1_POC: list_len 必须 >= 1（当前 {list_len}）");
    let names: [(&str, &str); 6] = [
        ("Late Night Drive", "合成器 / 氛围"),
        ("Focus Flow", "器乐 / 低保真"),
        ("Morning Coffee", "民谣 / 原声"),
        ("Rainy Window", "爵士 / 蓝调"),
        ("Gym Pulse", "电子 / 舞曲"),
        ("Sleep Deep", "白噪 / 环境"),
    ];

    names
        .iter()
        .enumerate()
        .map(|(pi, (name, desc))| {
            let tracks = (0..list_len)
                .map(|i| {
                    let title = TITLES[(pi * 7 + i * 3) % TITLES.len()];
                    let album = ALBUMS[(pi * 3 + i / 4) % ALBUMS.len()];
                    let mins = 2 + ((pi * 11 + i * 3) % 5);
                    let secs = ((pi * 17 + i * 13) % 60) + 1;
                    Track {
                        title: format!("{:02}. {}", i + 1, title),
                        album: album.to_string(),
                        duration: format!("{}:{:02}", mins, secs),
                        art: format!("{}/art-{}.{}", assets_dir, (pi + i) % 6 + 1, art_ext),
                    }
                })
                .collect();
            Playlist {
                name: name.to_string(),
                desc: desc.to_string(),
                tracks,
            }
        })
        .collect()
}
