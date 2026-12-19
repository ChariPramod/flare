fn main() {
    println!("cargo:rerun-if-changed=../../packages/db/migrations");
}
